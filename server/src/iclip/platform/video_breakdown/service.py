from __future__ import annotations

import uuid

import structlog

from iclip.platform.object_store.layout import MEDIA_PATHS
from iclip.platform.object_store.store import ObjectStoreUnavailable
from iclip.platform.video_breakdown.model import QwenBreakdownModel
from iclip.platform.video_breakdown.ports import BreakdownError, TemporaryObjects, VideoSplitter

_logger = structlog.stdlib.get_logger(__name__)


class BreakdownRunner:
    def __init__(
        self, *, model: QwenBreakdownModel, splitter: VideoSplitter, objects: TemporaryObjects
    ) -> None:
        self._model = model
        self._splitter = splitter
        self._objects = objects

    async def run(self, video_url: str, *, model_group: str | None) -> str:
        """拆一条视频；``model_group`` 是这次调模型用哪个配置组的密钥，``None`` 即默认组。

        静音视频和音轨暂存成公开对象交给模型读，调完不论成败都删掉。
        """
        split = await self._splitter.split(video_url)
        run_id = uuid.uuid4()
        # 上传前就记下 key：上传中途失败的对象也可能已写进桶里。
        written: list[str] = []
        try:
            video_key = MEDIA_PATHS.breakdown_silent_video(run_id=run_id)
            written.append(video_key)
            silent_url = await self._put(video_key, split.video, "video/mp4")
            audio_url: str | None = None
            if split.audio is not None:
                audio_key = MEDIA_PATHS.breakdown_audio(run_id=run_id)
                written.append(audio_key)
                audio_url = await self._put(audio_key, split.audio, "audio/mpeg")
            return await self._model.breakdown(silent_url, audio_url, model_group=model_group)
        finally:
            for key in written:
                await self._delete(key)

    async def _put(self, object_key: str, content: bytes, content_type: str) -> str:
        try:
            return await self._objects.put_public_object(
                object_key=object_key, content=content, content_type=content_type
            )
        except ObjectStoreUnavailable as exc:
            raise BreakdownError(f"视频拆解暂存素材失败（{exc}）", retryable=True) from exc

    async def _delete(self, object_key: str) -> None:
        try:
            await self._objects.delete_object(object_key)
        except ObjectStoreUnavailable as exc:
            _logger.warning("拆解临时对象删除失败", object_key=object_key, error=str(exc))


__all__ = ["BreakdownRunner"]
