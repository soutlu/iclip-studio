from __future__ import annotations

import pytest

from iclip.common.final_cut import MediaAddress, media_addresses

CLIP = "https://media.iclip.test/videos/clip.mp4"
AUDIO = "https://media.iclip.test/audio/music.mp3"
RAW_AMP = "https://a.test/x.mp4?a=1&timestamp=2&region=cn&copy=3"
EN = "https://media.iclip.test/dubbings/en.m4a"
DE = "https://media.iclip.test/dubbings/de.m4a"


@pytest.mark.parametrize(
    ("html", "expected"),
    [
        pytest.param(
            '<head><script src="vendor/gsap.min.js"></script></head><body>'
            f'<video src="{CLIP}" muted></video><audio src="{AUDIO}" data-hidden="true"></audio>'
            f'<video src="{CLIP}"></video><img src="https://media.iclip.test/poster.png"></body>',
            (MediaAddress(CLIP, "video"), MediaAddress(AUDIO, "audio")),
            id="video-and-audio-once-in-order",
        ),
        pytest.param(
            "<!-- 注释 --><audio src='https://a.test/x.mp3?a=1&amp;b=2'></audio>",
            (MediaAddress("https://a.test/x.mp3?a=1&b=2", "audio"),),
            id="hand-written-html-escapes",
        ),
        pytest.param(
            f'<video src="{RAW_AMP}"></video>',
            (MediaAddress(RAW_AMP, "video"),),
            id="raw-ampersands-like-entity-names",
        ),
        pytest.param(
            f'<video src="{CLIP}"></video><audio src="{EN}" data-locale="en"></audio>'
            f'<audio src="{DE}" data-locale="de"></audio>',
            (MediaAddress(CLIP, "video"), MediaAddress(EN, "audio"), MediaAddress(DE, "audio")),
            id="dubs-of-every-locale-as-audio",
        ),
    ],
)
def test_media_addresses_lists_each_source_once_in_order(
    html: str, expected: tuple[MediaAddress, ...]
) -> None:
    assert media_addresses(html) == expected
