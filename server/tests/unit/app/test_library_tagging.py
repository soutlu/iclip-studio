from __future__ import annotations

import json
import uuid

import httpx
import pytest

from iclip.app.library_tagging import (
    TAG_MAX_OUTPUT_TOKENS,
    TAG_MODEL,
    TAG_REASONING_EFFORT,
    TAG_TIMEOUT_SECONDS,
    build_tag_request,
    parse_tag_answer,
)
from iclip.domains.tagging.models import TaggingFailed, TagNode
from tests.helpers.references import FakeArk, ark_pipeline, tag_answer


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


def test_schema_encodes_flat_nested_guides_empty_dim_and_duplicate_guard() -> None:
    guided = node("质感", node("室内", guide="室内环境"), node("户外"), ai=True)
    req = build_tag_request([CATEGORY, guided, SCENE, node("新维度", ai=True)])
    fmt, schema = req.text_format, req.text_format["schema"]
    assert (fmt["type"], fmt["strict"], schema["required"], schema["additionalProperties"]) == (
        "json_schema",
        True,
        ["d1", "d2", "d3", "d4"],
        False,
    )
    assert schema["properties"]["d1"]["items"]["enum"] == ["跑鞋", "拖鞋"]
    assert schema["properties"]["d2"]["items"]["anyOf"] == [
        {"type": "string", "enum": ["室内"], "description": "室内环境"},
        {"type": "string", "enum": ["户外"]},
    ]
    city, sport, unclass = schema["properties"]["d3"]["items"]["anyOf"]
    commute, walk = city["properties"]["subcategories"]["items"]["anyOf"]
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
    assert (
        walk["properties"]["subcategories"]["maxItems"],
        unclass["properties"]["subcategories"]["maxItems"],
    ) == (0, 0)
    assert (
        sport["properties"]["subcategories"]["items"]["enum"] == ["跑步"]
        and schema["properties"]["d4"]["maxItems"] == 0
    )
    assert all(name not in req.system_prompt for name in ("品类", "场景", "跑鞋", "步行"))

    with pytest.raises(RuntimeError, match="居家"):
        build_tag_request([node("场景", node("居家"), node("户外", node("居家")), ai=True)])


def test_parse_tag_answer_dedups_keeps_deepest_allows_parent_stops_and_rejects_malformed() -> None:
    req = build_tag_request([CATEGORY, SCENE])
    cats, scenes = ids_of(CATEGORY), ids_of(SCENE)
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
    assert parse_tag_answer(raw, req) == (
        cats["跑鞋"],
        cats["拖鞋"],
        scenes["步行"],
        scenes["骑行"],
        scenes["日常散步"],
        scenes["跑步"],
        scenes["未细分场景"],
    )
    for payload, exp in (
        ({"d1": [], "d2": []}, ()),
        ({"d1": [], "d2": [{"category": "城市", "subcategories": []}]}, (scenes["城市"],)),
        (
            {
                "d1": [],
                "d2": [
                    {
                        "category": "城市",
                        "subcategories": [{"category": "通勤", "subcategories": []}],
                    }
                ],
            },
            (scenes["通勤"],),
        ),
    ):
        assert parse_tag_answer(json.dumps(payload), req) == exp

    empty_req = build_tag_request([node("新维度", ai=True)])
    assert parse_tag_answer('{"d1": []}', empty_req) == ()
    with pytest.raises(TaggingFailed) as err:
        parse_tag_answer('{"d1": ["任意标签"]}', empty_req)
    assert err.value.code == "model_failed"

    for bad in (
        "```json\n{}\n```",
        "[]",
        '{"d1": []}',
        '{"d1": [], "d2": [], "d3": []}',
        '{"d1": "跑鞋", "d2": []}',
        '{"d1": ["人字拖"], "d2": []}',
        '{"d1": ["步行"], "d2": []}',
        '{"d1": [], "d2": ["城市"]}',
        '{"d1": [], "d2": [{"category": "城市", "subcategories": ["步行"]}]}',
        '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤", "subcategories": ["跑步"]}]}]}',
        '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "日常散步", "subcategories": ["步行"]}]}]}',
        '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤"}]}]}',
        '{"d1": [], "d2": [{"category": "城市", "subcategories": [{"category": "通勤", "subcategories": [], "extra": true}]}]}',
    ):
        with pytest.raises(TaggingFailed) as caught:
            parse_tag_answer(bad, req)
        assert caught.value.code == "model_failed"


async def test_tagger_ark_protocol_and_network_failure_classification() -> None:
    ark = FakeArk(tag=tag_answer({"d1": ["拖鞋"]}))
    _, tagger = ark_pipeline(ark)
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
    _, failing = ark_pipeline(FakeArk(tag=httpx.ConnectError("refused")))
    with pytest.raises(TaggingFailed) as err:
        await failing.tag("一段拆解", [CATEGORY], model_group=None)
    assert err.value.code == "model_call_failed"
