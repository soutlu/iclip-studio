from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
import pytest

from iclip.app.library_tagging import (
    TAG_MAX_OUTPUT_TOKENS,
    TAG_MODEL,
    TAG_REASONING_EFFORT,
    TAG_TIMEOUT_SECONDS,
    TagRequest,
    build_tag_request,
    parse_tag_answer,
)
from iclip.domains.tagging.models import TaggingFailed, TagNode
from tests.helpers.references import FakeModelCalls, model_pipeline, tag_answer


def node(name: str, *children: TagNode, guide: str | None = None, ai: bool = False) -> TagNode:
    own = uuid.uuid4()
    adopted = tuple(
        TagNode(
            id=c.id,
            parent_id=own,
            name=c.name,
            auto_fill=None,
            guide=c.guide,
            position=i,
            children=c.children,
        )
        for i, c in enumerate(children)
    )
    return TagNode(
        id=own,
        parent_id=None,
        name=name,
        auto_fill="ai" if ai else None,
        guide=guide,
        position=0,
        children=adopted,
    )


CATEGORY = node("品类", node("跑鞋"), node("拖鞋"), guide="看出场的产品", ai=True)
SCENE = node(
    "场景",
    node(
        "城市",
        node("通勤", node("步行", guide="走路"), node("骑行"), guide="上下班"),
        node("日常散步"),
        guide="城市场景",
    ),
    node("运动", node("跑步")),
    node("未细分场景"),
    ai=True,
)


def ids_of(dim: TagNode) -> dict[str, uuid.UUID]:
    return {one.name: one.id for one in dim.descendants()}


SCENES = ids_of(SCENE)


@pytest.fixture
def schema_request() -> TagRequest:
    guided = node("质感", node("室内", guide="室内环境"), node("户外"), ai=True)
    return build_tag_request([CATEGORY, guided, SCENE, node("新维度", ai=True)])


@pytest.fixture
def scene_request() -> TagRequest:
    return build_tag_request([CATEGORY, SCENE])


def test_each_dimension_is_a_required_strict_property_with_its_own_options(
    schema_request: TagRequest,
) -> None:
    fmt, schema = schema_request.text_format, schema_request.text_format["schema"]
    assert (fmt["type"], fmt["strict"], schema["required"], schema["additionalProperties"]) == (
        "json_schema",
        True,
        ["d1", "d2", "d3", "d4"],
        False,
    )
    assert schema["properties"]["d1"]["items"]["enum"] == ["跑鞋", "拖鞋"]


def test_flat_options_keep_their_configured_guides(schema_request: TagRequest) -> None:
    schema = schema_request.text_format["schema"]
    assert schema["properties"]["d2"]["items"]["anyOf"] == [
        {"type": "string", "enum": ["室内"], "description": "室内环境"},
        {"type": "string", "enum": ["户外"]},
    ]


def test_three_level_schema_keeps_each_branches_own_options_and_guides(
    schema_request: TagRequest,
) -> None:
    schema = schema_request.text_format["schema"]
    city, _, _ = schema["properties"]["d3"]["items"]["anyOf"]
    commute, _ = city["properties"]["subcategories"]["items"]["anyOf"]
    assert city["properties"]["category"]["description"] == "城市场景"
    assert commute["properties"]["category"] == {
        "type": "string",
        "enum": ["通勤"],
        "description": "上下班",
    }
    assert commute["properties"]["subcategories"]["items"]["anyOf"] == [
        {"type": "string", "enum": ["步行"], "description": "走路"},
        {"type": "string", "enum": ["骑行"]},
    ]


def test_leaves_and_empty_dimensions_allow_no_deeper_choices(schema_request: TagRequest) -> None:
    schema = schema_request.text_format["schema"]
    city, sport, unclass = schema["properties"]["d3"]["items"]["anyOf"]
    _, walk = city["properties"]["subcategories"]["items"]["anyOf"]
    assert (
        walk["properties"]["subcategories"]["maxItems"],
        unclass["properties"]["subcategories"]["maxItems"],
    ) == (0, 0)
    assert (
        sport["properties"]["subcategories"]["items"]["enum"] == ["跑步"]
        and schema["properties"]["d4"]["maxItems"] == 0
    )


def test_the_system_prompt_names_no_dimension_or_option(schema_request: TagRequest) -> None:
    assert all(
        name not in schema_request.system_prompt for name in ("品类", "场景", "跑鞋", "步行")
    )


def test_a_name_repeated_within_a_dimension_is_a_broken_tree() -> None:
    with pytest.raises(RuntimeError, match="居家"):
        build_tag_request([node("场景", node("居家"), node("户外", node("居家")), ai=True)])


def test_three_level_answers_keep_only_the_most_specific_unique_choices(
    scene_request: TagRequest,
) -> None:
    cats = ids_of(CATEGORY)
    raw = json.dumps(
        {
            "d1": ["跑鞋", "拖鞋", "跑鞋"],
            "d2": [
                {"category": "城市", "subcategories": []},
                {
                    "category": "城市",
                    "subcategories": [
                        {"category": "通勤", "subcategories": []},
                        {"category": "通勤", "subcategories": ["步行", "骑行", "步行"]},
                        {"category": "日常散步", "subcategories": []},
                    ],
                },
                {"category": "运动", "subcategories": ["跑步"]},
                {"category": "未细分场景", "subcategories": []},
            ],
        }
    )
    assert parse_tag_answer(raw, scene_request) == (
        cats["跑鞋"],
        cats["拖鞋"],
        SCENES["步行"],
        SCENES["骑行"],
        SCENES["日常散步"],
        SCENES["跑步"],
        SCENES["未细分场景"],
    )


@pytest.mark.parametrize(
    ("payload", "exp"),
    [
        pytest.param({"d1": [], "d2": []}, (), id="nothing"),
        pytest.param(
            {"d1": [], "d2": [{"category": "城市", "subcategories": []}]},
            (SCENES["城市"],),
            id="top-level-parent",
        ),
        pytest.param(
            {
                "d1": [],
                "d2": [
                    {
                        "category": "城市",
                        "subcategories": [{"category": "通勤", "subcategories": []}],
                    }
                ],
            },
            (SCENES["通勤"],),
            id="second-level-parent",
        ),
    ],
)
def test_three_level_answers_may_stop_at_any_parent_or_select_nothing(
    scene_request: TagRequest, payload: dict[str, Any], exp: tuple[uuid.UUID, ...]
) -> None:
    assert parse_tag_answer(json.dumps(payload), scene_request) == exp


def test_an_empty_dimension_only_accepts_an_empty_array() -> None:
    empty_req = build_tag_request([node("新维度", ai=True)])
    assert parse_tag_answer('{"d1": []}', empty_req) == ()
    with pytest.raises(TaggingFailed) as err:
        parse_tag_answer('{"d1": ["任意标签"]}', empty_req)
    assert err.value.code == "model_failed"


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param("```json\n{}\n```", id="fenced"),
        pytest.param("[]", id="top-level-array"),
        pytest.param('{"d1": []}', id="missing-dimension"),
        pytest.param('{"d1": [], "d2": [], "d3": []}', id="extra-dimension"),
        pytest.param('{"d1": "跑鞋", "d2": []}', id="not-a-list"),
        pytest.param('{"d1": ["人字拖"], "d2": []}', id="off-list"),
        pytest.param('{"d1": ["步行"], "d2": []}', id="other-dimensions-option"),
        pytest.param('{"d1": [], "d2": ["城市"]}', id="nested-as-string"),
        pytest.param(
            '{"d1": [], "d2": [{"category": "城市", "subcategories": ["步行"]}]}',
            id="skipped-level",
        ),
        pytest.param(
            '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤", "subcategories": ["跑步"]}]}]}',
            id="other-branchs-child",
        ),
        pytest.param(
            '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "日常散步", "subcategories": ["步行"]}]}]}',
            id="children-under-a-leaf",
        ),
        pytest.param(
            '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤"}]}]}',
            id="missing-subcategories",
        ),
        pytest.param(
            '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤", "subcategories": [], "extra": true}]}]}',
            id="extra-key",
        ),
    ],
)
def test_anything_off_list_or_malformed_fails_as_model_failed(
    scene_request: TagRequest, bad: str
) -> None:
    with pytest.raises(TaggingFailed) as caught:
        parse_tag_answer(bad, scene_request)
    assert caught.value.code == "model_failed"


async def test_the_call_sends_the_text_with_the_request_built_for_these_dimensions() -> None:
    ark = FakeModelCalls(tag=tag_answer({"d1": ["拖鞋"]}))
    _, tagger = model_pipeline(ark)
    assert await tagger.tag("一段拆解", [CATEGORY], model_group="mkt") == (
        ids_of(CATEGORY)["拖鞋"],
    )
    (call,), (sent,) = ark.calls, ark.tag_requests
    assert (call["declaration"], call["model"], call["model_group"], call["read_timeout"]) == (
        "volcengine",
        TAG_MODEL,
        "mkt",
        TAG_TIMEOUT_SECONDS,
    )
    assert (sent["text"], sent["reasoning"], sent["max_output_tokens"]) == (
        {"format": build_tag_request([CATEGORY]).text_format},
        {"effort": TAG_REASONING_EFFORT},
        TAG_MAX_OUTPUT_TOKENS,
    )


async def test_an_unreachable_model_fails_as_a_call_failure() -> None:
    _, failing = model_pipeline(FakeModelCalls(tag=httpx.ConnectError("refused")))
    with pytest.raises(TaggingFailed) as err:
        await failing.tag("一段拆解", [CATEGORY], model_group=None)
    assert err.value.code == "model_call_failed"
