from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from iclip.domains.generation.models import GenerationOutput
from iclip.domains.generation.provider import ProviderError
from iclip.domains.generation.schemas import SubtitleSentence, SubtitleWord
from iclip.domains.generation.subtitles import sentences_from_response


def _body(sentences: Any) -> dict[str, Any]:
    return {
        "output": {"text": "整段文字", "sentences": sentences},
        "usage": {"duration": 4},
        "request_id": "req-1",
    }


def _word(b: int, e: int, text: str, punct: str = "") -> dict[str, Any]:
    return {
        "begin_time": b,
        "end_time": e,
        "text": text,
        "punctuation": punct,
        "fixed": False,
        "speaker_id": 0,
    }


def _sent(b: int, e: int, text: str, speaker: Any = 0, words: Any = None) -> dict[str, Any]:
    return {
        "begin_time": b,
        "end_time": e,
        "text": text,
        "speaker_id": speaker,
        "sentence_id": 1,
        "sentence_end": True,
        "channel_id": 0,
        "words": [_word(b, e, text)] if words is None else words,
    }


def test_words_keep_their_times_text_and_following_punctuation_in_order() -> None:
    no_punct = {k: v for k, v in _word(0, 215, "秋").items() if k != "punctuation"}

    (s,) = sentences_from_response(
        _body(
            [
                _sent(
                    0,
                    3440,
                    "秋天来了。",
                    words=[
                        no_punct,
                        _word(215, 645, "天来了", "，"),
                        _word(645, 3440, "散步", "。"),
                    ],
                )
            ]
        )
    )

    assert s.words == (
        SubtitleWord(start_ms=0, end_ms=215, text="秋", punctuation=""),
        SubtitleWord(start_ms=215, end_ms=645, text="天来了", punctuation="，"),
        SubtitleWord(start_ms=645, end_ms=3440, text="散步", punctuation="。"),
    )


@pytest.mark.parametrize(
    "sentence",
    [
        pytest.param(
            {k: v for k, v in _sent(0, 900, "嗯。", speaker=None).items() if k != "words"},
            id="words-key-omitted-speaker-null",
        ),
        pytest.param(
            {k: v for k, v in _sent(0, 900, "嗯。").items() if k != "speaker_id"} | {"words": None},
            id="words-null-speaker-key-omitted",
        ),
    ],
)
def test_a_sentence_without_words_or_speaker_has_no_words_and_keeps_null(
    sentence: dict[str, Any],
) -> None:
    (s,) = sentences_from_response(_body([sentence]))

    assert (s.words, s.speaker) == ((), None)


def test_a_stored_sentence_from_before_word_timing_reads_back_without_words() -> None:
    assert GenerationOutput.model_validate(
        {"sentences": [{"start_ms": 0, "end_ms": 900, "text": "好", "speaker": 0}]}
    ).sentences == (SubtitleSentence(start_ms=0, end_ms=900, text="好", speaker=0, words=()),)


def test_a_stored_word_with_reversed_times_is_refused() -> None:
    with pytest.raises(ValidationError, match="end_ms 不能早于 start_ms"):
        GenerationOutput.model_validate(
            {
                "sentences": [
                    {
                        "start_ms": 0,
                        "end_ms": 900,
                        "text": "好",
                        "speaker": 0,
                        "words": [
                            {"start_ms": 500, "end_ms": 100, "text": "好", "punctuation": ""}
                        ],
                    }
                ]
            }
        )


@pytest.mark.parametrize(
    ("body", "fragment"),
    [
        pytest.param(_body(None), "不是数组", id="sentences-null"),
        pytest.param(_body(["不是对象"]), "不是对象", id="sentence-not-object"),
        pytest.param(
            _body([{"begin_time": 0, "text": "缺"}]),
            "begin_time / end_time / text",
            id="sentence-missing-end",
        ),
        pytest.param(
            _body([_sent(0, 100, "x") | {"begin_time": True}]),
            "begin_time / end_time / text",
            id="sentence-bool-begin",
        ),
        pytest.param(
            _body([_sent(0, 100, "x", speaker="甲")]),
            "speaker_id 不是整数",
            id="sentence-speaker-not-int",
        ),
        pytest.param(
            _body([_sent(500, 100, "倒", words=[])]),
            r"output\.sentences\[0\] 的时间不合法",
            id="sentence-reversed-times",
        ),
        pytest.param(
            _body([_sent(0, 100, "x"), _sent(200, 300, "y", words="坏")]),
            r"sentences\[1\]\.words 不是数组",
            id="words-not-array",
        ),
        pytest.param(
            _body([_sent(0, 100, "x"), _sent(200, 300, "y", words=[_word(0, 50, "a"), "坏"])]),
            r"words\[1\] 不是对象",
            id="word-not-object",
        ),
        pytest.param(
            _body(
                [
                    _sent(0, 100, "x"),
                    _sent(200, 300, "y", words=[_word(0, 50, "a") | {"begin_time": True}]),
                ]
            ),
            r"words\[0\] 缺 begin_time",
            id="word-bool-begin",
        ),
        pytest.param(
            _body(
                [
                    _sent(0, 100, "x"),
                    _sent(200, 300, "y", words=[_word(0, 50, "a") | {"punctuation": 1}]),
                ]
            ),
            r"punctuation 不是字符串",
            id="word-punctuation-not-string",
        ),
        pytest.param(
            _body([_sent(0, 100, "x"), _sent(200, 300, "y", words=[_word(50, 0, "倒")])]),
            r"words\[0\] 的时间不合法",
            id="word-reversed-times",
        ),
        pytest.param(
            _body([_sent(0, 100, "x"), _sent(200, 300, "y", words=[_word(-10, 0, "负")])]),
            r"words\[0\] 的时间不合法",
            id="word-negative-start",
        ),
    ],
)
def test_malformed_sentences_or_words_fail_explicitly(body: dict[str, Any], fragment: str) -> None:
    with pytest.raises(ProviderError, match=fragment) as err:
        sentences_from_response(body)

    assert (err.value.code, err.value.retryable) == ("PROVIDER_MALFORMED", False)
