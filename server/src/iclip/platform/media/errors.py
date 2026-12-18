class MediaError(RuntimeError):
    pass


class NoAudioStream(MediaError):
    pass


class MediaTooLarge(MediaError):
    """下载的素材超出调用方给的字节上限。"""


__all__ = ["MediaError", "MediaTooLarge", "NoAudioStream"]
