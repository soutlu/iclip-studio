from __future__ import annotations

import contextlib
import json
from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs

from iclip.app.final_cut_translation import (
    build_translation_request,
    parse_translation_answer,
)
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
    "reply",
    [
        pytest.param(httpx.Response(429, text="slow down"), id="429"),
        pytest.param(httpx.ConnectError("refused"), id="unreachable"),
        pytest.param(_ark_resp("", status="incomplete"), id="incomplete"),
    ],
)
async def test_a_failed_call_is_reported_as_a_call_failure(
    reply: httpx.Response | httpx.ConnectError,
) -> None:
    with pytest.raises(FinalCutTranslationFailed) as err:
        await ark_translator(FakeModelCalls(tag=reply)).translate(
            ENTRIES, locale="en", model_group=None
        )
    assert err.value.code == "model_call_failed"
