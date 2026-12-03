from __future__ import annotations

import contextlib
import json
from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.app.final_cut_translation import (
    TRANSLATE_MAX_OUTPUT_TOKENS,
    TRANSLATE_MODEL,
    TRANSLATE_REASONING_EFFORT,
    TRANSLATE_TIMEOUT_SECONDS,
    build_translation_request,
    parse_translation_answer,
)
from iclip.common.final_cut import LANGUAGE_NAMES, TargetLocale
from iclip.domains.conversations.final_cut_translation import (
    FinalCutText,
    FinalCutTranslationFailed,
)
from tests.helpers.references import FakeModelCalls, ark_translator, responses_body

ENTRIES = (
    FinalCutText(id="t1", text="这双鞋只要 199 元"),
    FinalCutText(id="t2", text="第一行\n第二行 #轻跑"),
    FinalCutText(id="t3", text="Nike Air"),
)


def _answer(*pairs: tuple[str, str], **extra: Any) -> str:
    return json.dumps({"translations": [{"id": k, "text": v} for k, v in pairs], **extra})


def _ark_resp(raw: str, *, status: str = "completed") -> httpx.Response:
    return httpx.Response(200, json=responses_body(raw, status=status))


@pytest.mark.parametrize(
    "locale",
    [
        pytest.param("zh", id="zh"),
        pytest.param("en", id="en"),
        pytest.param("de", id="de"),
        pytest.param("es", id="es"),
        pytest.param("fr", id="fr"),
    ],
)
def test_the_system_prompt_names_the_target_language_and_no_other(locale: TargetLocale) -> None:
    req = build_translation_request(ENTRIES, locale)
    assert LANGUAGE_NAMES[locale] in req.system_prompt
    assert not any(name in req.system_prompt for k, name in LANGUAGE_NAMES.items() if k != locale)


def test_the_request_carries_every_entry_with_its_newlines_and_limits_answer_ids() -> None:
    en_req = build_translation_request(ENTRIES, "en")
    assert "第一行\\n第二行" in en_req.user_text
    item = en_req.text_format["schema"]["properties"]["translations"]["items"]
    assert (
        en_req.text_format["type"],
        en_req.text_format["strict"],
        item["properties"]["id"]["enum"],
    ) == ("json_schema", True, ["t1", "t2", "t3"])


@pytest.mark.parametrize(
    ("raw", "reason"),
    [
        pytest.param(_answer(("t1", "a"), ("t2", "b")), "缺了 id 't3'", id="missing"),
        pytest.param(
            _answer(("t1", "a"), ("t2", "b"), ("t3", "c"), ("t4", "d")),
            "多出了请求里没有的 id 't4'",
            id="extra-id",
        ),
        pytest.param(
            _answer(("t1", "a"), ("t1", "a"), ("t2", "b"), ("t3", "c")),
            "id 't1' 出现了不止一次",
            id="duplicate",
        ),
        pytest.param(
            _answer(("t1", "a"), ("t2", "  \n"), ("t3", "c")), "'t2' 的译文是空的", id="blank"
        ),
        pytest.param("not json", "不是 JSON", id="not-json"),
        pytest.param(json.dumps([{"id": "t1", "text": "a"}]), "结构不对", id="top-level-array"),
        pytest.param(_answer(("t1", "a"), note="x"), "结构不对", id="extra-key"),
        pytest.param(
            json.dumps({"translations": [{"id": 1, "text": "a"}]}), "结构不对", id="non-string-id"
        ),
    ],
)
def test_unusable_answers_fail_without_falling_back_to_the_source(raw: str, reason: str) -> None:
    with pytest.raises(FinalCutTranslationFailed) as err:
        parse_translation_answer(raw, ENTRIES)
    assert err.value.code == "model_failed" and reason in str(err.value)


async def test_the_call_goes_to_the_translation_model_with_the_built_request() -> None:
    ark = FakeModelCalls(tag=_ark_resp(_answer(("t2", "DOS"), ("t1", "UNO"), ("t3", "TRES"))))
    await ark_translator(ark).translate(ENTRIES, locale="es", model_group="mkt")
    (call,) = ark.calls
    assert (call["declaration"], call["model"], call["model_group"], call["read_timeout"]) == (
        "volcengine",
        TRANSLATE_MODEL,
        "mkt",
        TRANSLATE_TIMEOUT_SECONDS,
    )
    assert (call["payload"]["reasoning"], call["payload"]["max_output_tokens"]) == (
        {"effort": TRANSLATE_REASONING_EFFORT},
        TRANSLATE_MAX_OUTPUT_TOKENS,
    )


@pytest.mark.parametrize(
    "reply",
    [
        pytest.param(_ark_resp(_answer(("t2", "DOS"), ("t1", "UNO"), ("t3", "TRES"))), id="done"),
        pytest.param(_ark_resp(_answer(("t1", "UNO"))), id="failed"),
    ],
)
async def test_logs_carry_counts_but_never_the_texts(reply: httpx.Response) -> None:
    with capture_logs() as logs, contextlib.suppress(FinalCutTranslationFailed):
        await ark_translator(FakeModelCalls(tag=reply)).translate(
            ENTRIES, locale="es", model_group=None
        )
    (ev,) = [one for one in logs if str(one["event"]).startswith("final-cut 翻译")]
    assert (ev["locale"], ev["count"]) == ("es", 3)
    assert all(t not in repr(logs) for t in (*(e.text for e in ENTRIES), "UNO", "DOS", "TRES"))


@pytest.mark.parametrize(
    ("reply", "code"),
    [
        pytest.param(httpx.Response(429, text="slow down"), "model_call_failed", id="429"),
        pytest.param(httpx.ConnectError("refused"), "model_call_failed", id="unreachable"),
        pytest.param(_ark_resp("", status="incomplete"), "model_call_failed", id="incomplete"),
        pytest.param(_ark_resp("不是 JSON"), "model_failed", id="bad-answer"),
    ],
)
async def test_call_failures_split_by_whether_another_try_may_help(
    reply: httpx.Response | httpx.ConnectError, code: str
) -> None:
    with pytest.raises(FinalCutTranslationFailed) as err:
        await ark_translator(FakeModelCalls(tag=reply)).translate(
            ENTRIES, locale="en", model_group=None
        )
    assert err.value.code == code
