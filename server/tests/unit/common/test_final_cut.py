from __future__ import annotations

from iclip.common.final_cut import MediaAddress, media_addresses

CLIP = "https://media.iclip.test/videos/clip.mp4"
AUDIO = "https://media.iclip.test/audio/music.mp3"


def test_media_addresses_dedups_unescapes_preserves_raw_amps_and_lists_dubs() -> None:
    html = (
        '<head><script src="vendor/gsap.min.js"></script></head><body>'
        f'<video src="{CLIP}" muted></video><audio src="{AUDIO}" data-hidden="true"></audio>'
        f'<video src="{CLIP}"></video><img src="https://media.iclip.test/poster.png"></body>'
    )
    assert media_addresses(html) == (MediaAddress(CLIP, "video"), MediaAddress(AUDIO, "audio"))

    escaped = "<!-- 注释 --><audio src='https://a.test/x.mp3?a=1&amp;b=2'></audio>"
    assert media_addresses(escaped) == (MediaAddress("https://a.test/x.mp3?a=1&b=2", "audio"),)

    raw_amp = "https://a.test/x.mp4?a=1&timestamp=2&region=cn&copy=3"
    assert media_addresses(f'<video src="{raw_amp}"></video>') == (MediaAddress(raw_amp, "video"),)

    en, de = "https://media.iclip.test/dubbings/en.m4a", "https://media.iclip.test/dubbings/de.m4a"
    dubs = f'<video src="{CLIP}"></video><audio src="{en}" data-locale="en"></audio><audio src="{de}" data-locale="de"></audio>'
    assert media_addresses(dubs) == (
        MediaAddress(CLIP, "video"),
        MediaAddress(en, "audio"),
        MediaAddress(de, "audio"),
    )
