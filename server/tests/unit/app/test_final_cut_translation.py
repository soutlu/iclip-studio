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
from tests.helpers.references import FakeArk, ark_translator, responses_body

ENTRIES = (
    FinalCutText(id="t1", text="这双鞋只要 199 元"),
    FinalCutText(id="t2", text="第一行\n第二行 #轻跑"),
    FinalCutText(id="t3", text="Nike Air"),
)


def _answer(*pairs: tuple[str, str], **extra: Any) -> str:
    return json.dumps({"translations": [{"id": k, "text": v} for k, v in pairs], **extra})


def _ark_resp(raw: str, *, status: str = "completed") -> httpx.Response:
    return httpx.Response(200, json=responses_body(raw, status=status))


def test_request_builder_isolates_locale_keeps_newlines_and_validates_answers() -> None:
    locales: tuple[TargetLocale, ...] = ("zh", "en", "de", "es", "fr")
    for locale in locales:
        req = build_translation_request(ENTRIES, locale)
        assert LANGUAGE_NAMES[locale] in req.system_prompt
        assert not any(
            name in req.system_prompt for k, name in LANGUAGE_NAMES.items() if k != locale
        )

    en_req = build_translation_request(ENTRIES, "en")
    assert "第一行\\n第二行" in en_req.user_text
    item = en_req.text_format["schema"]["properties"]["translations"]["items"]
    assert (
        en_req.text_format["type"],
        en_req.text_format["strict"],
        item["properties"]["id"]["enum"],
    ) == ("json_schema", True, ["t1", "t2", "t3"])

    for raw, reason in (
        (_answer(("t1", "a"), ("t2", "b")), "缺了 id 't3'"),
        (_answer(("t1", "a"), ("t2", "b"), ("t3", "c"), ("t4", "d")), "多出了请求里没有的 id 't4'"),
        (_answer(("t1", "a"), ("t1", "a"), ("t2", "b"), ("t3", "c")), "id 't1' 出现了不止一次"),
        (_answer(("t1", "a"), ("t2", "  \n"), ("t3", "c")), "'t2' 的译文是空的"),
        ("not json", "不是 JSON"),
        (json.dumps([{"id": "t1", "text": "a"}]), "结构不对"),
        (_answer(("t1", "a"), note="x"), "结构不对"),
        (json.dumps({"translations": [{"id": 1, "text": "a"}]}), "结构不对"),
    ):
        with pytest.raises(FinalCutTranslationFailed) as err:
            parse_translation_answer(raw, ENTRIES)
        assert err.value.code == "model_failed" and reason in str(err.value)


async def test_ark_translator_parameters_log_redaction_and_transient_errors() -> None:
    ark = FakeArk(tag=_ark_resp(_answer(("t2", "DOS"), ("t1", "UNO"), ("t3", "TRES"))))
    with capture_logs() as ok_logs:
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

    # Logs carry count/locale on both success and failure, never user text or translations
    with capture_logs() as fail_logs, contextlib.suppress(FinalCutTranslationFailed):
        await ark_translator(FakeArk(tag=_ark_resp(_answer(("t1", "UNO"))))).translate(
            ENTRIES, locale="es", model_group=None
        )
    for logs in (ok_logs, fail_logs):
        (ev,) = [one for one in logs if str(one["event"]).startswith("final-cut 翻译")]
        assert (ev["locale"], ev["count"]) == ("es", 3)
        assert all(t not in repr(logs) for t in (*(e.text for e in ENTRIES), "UNO", "DOS", "TRES"))

    for reply, code in (
        (httpx.Response(429, text="slow down"), "model_call_failed"),
        (httpx.ConnectError("refused"), "model_call_failed"),
        (_ark_resp("", status="incomplete"), "model_call_failed"),
        (_ark_resp("不是 JSON"), "model_failed"),
    ):
        with pytest.raises(FinalCutTranslationFailed) as err:
            await ark_translator(FakeArk(tag=reply)).translate(
                ENTRIES, locale="en", model_group=None
            )
        assert err.value.code == code
