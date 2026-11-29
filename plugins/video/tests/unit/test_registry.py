from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, cast

import httpx
import pytest
from agent_runtime.harness.background import BackgroundTools
from agent_runtime.model_connections import ModelConnection
from agent_runtime.plugins.base import PluginHost, PluginRegistry
from agent_runtime.plugins.workspace.capability import Workspace
from pydantic import ValidationError

from iclip_video.iclip_studio.capability import IclipStudio
from iclip_video.registry import open_video_plugins
from iclip_video.shot_video.generation import IMAGE_MODEL
from iclip_video.video.capability import Video
from iclip_video.video_breakdown.capability import VideoBreakdown, VideoBreakdownPlugin
from iclip_video.video_understanding import DECLARATION, MODEL
from tests.helpers.file_store import FakeFileStore
from tests.helpers.model_connections import FakeModelConnections

TOKEN = "runtime-internal-test-token-0123456789"
INTERNAL_API = {"base_url": "http://server.test", "token_env": "RUNTIME_INTERNAL_TOKEN"}
ALWAYS = {"workspace", "iclip_studio", "video_shots", "video"}
IMAGE_URL = "https://bucket.oss-ap-southeast-1.aliyuncs.com/style.jpg"
SERVICES_PATH = "/internal/runtime/plugins/services"
ARK = ModelConnection(responses_url="https://relay.example/api/v3/responses", api_key="sk-test-ark")


@pytest.fixture(autouse=True)
def secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("RUNTIME_INTERNAL_TOKEN", TOKEN)


@dataclass
class Server:
    models: tuple[str, ...] = (IMAGE_MODEL,)
    shot_video: bool = True
    video_breakdown: bool = True
    status: int = 200
    seen: list[httpx.Request] = field(default_factory=list)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(request)
        if request.url.path == SERVICES_PATH:
            shot = {"image_models": list(self.models)} if self.shot_video else None
            return httpx.Response(
                self.status, json={"shot_video": shot, "video_breakdown": self.video_breakdown}
            )
        return httpx.Response(
            200,
            json={
                "FileSize": {"value": "1"},
                "Format": {"value": "png"},
                "ImageHeight": {"value": "1"},
                "ImageWidth": {"value": "1"},
            },
        )

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


def _host(conns: FakeModelConnections | None = None) -> PluginHost:
    return PluginHost(files=FakeFileStore(), model_connection=conns or FakeModelConnections())


async def _reg(config: dict[str, Any], server: Server | None = None) -> PluginRegistry:
    srv = server or Server()
    async with open_video_plugins(
        config, internal_transport=srv.transport(), outbound_transport=srv.transport()
    ) as bind:
        return bind(_host())


async def test_registration_handshake_startup_checks_and_late_binding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    idle = Server()
    assert set(await _reg({}, idle)) == ALWAYS and idle.seen == []

    srv = Server()
    reg = await _reg({"internal_api": INTERNAL_API, "video_breakdown": {}, "shot_video": {}}, srv)
    assert set(reg) == ALWAYS | {"video_breakdown", "shot_video"}
    for name, plugin in reg.items():
        assert plugin.get_serialization_name() == name
        plugin.from_spec()
    (req,) = srv.seen
    assert (str(req.url), req.headers["authorization"]) == (
        f"http://server.test{SERVICES_PATH}",
        f"Bearer {TOKEN}",
    )

    studio = reg["iclip_studio"].from_spec()
    assert (
        isinstance(studio, IclipStudio)
        and "check_film" in studio.get_toolset().tools
        and "generate_images" not in studio.get_toolset().tools
    )
    vb = reg["video_breakdown"].from_spec()
    assert (
        isinstance(vb, VideoBreakdownPlugin)
        and isinstance(vb.capabilities[0], VideoBreakdown)
        and isinstance(vb.capabilities[1], BackgroundTools)
    )
    assert reg["video_breakdown"].required_plugins() == ("workspace",)

    # Startup service, model, HTTP status, and reachability failures
    for cfg, bad_srv, match in (
        (
            {"internal_api": INTERNAL_API, "shot_video": {}},
            Server(shot_video=False),
            r"后端 config\.yaml 要写 shot_video:",
        ),
        (
            {"internal_api": INTERNAL_API, "video_breakdown": {}},
            Server(video_breakdown=False),
            r"后端 config\.yaml 要写 iclip_studio 段",
        ),
        (
            {"internal_api": INTERNAL_API, "shot_video": {}},
            Server(models=("gpt-image-2.5",)),
            f"出图工具要 {IMAGE_MODEL}.*gpt-image-2\\.5",
        ),
        ({"internal_api": INTERNAL_API, "shot_video": {}}, Server(status=401), "答 401"),
    ):
        with pytest.raises(RuntimeError, match=match):
            await _reg(cfg, bad_srv)
    with pytest.raises(RuntimeError) as both:
        await _reg(
            {"internal_api": INTERNAL_API, "shot_video": {}, "video_breakdown": {}},
            Server(shot_video=False, video_breakdown=False),
        )
    assert "shot_video: {}" in str(both.value) and "iclip_studio" in str(both.value)

    for err in (httpx.ConnectError("refused"), httpx.ConnectTimeout("timed out")):

        def unreachable(_req: httpx.Request, e: httpx.HTTPError = err) -> httpx.Response:
            raise e

        with pytest.raises(
            RuntimeError, match="shot_video 启动时要向后端取它开了哪些插件服务"
        ) as caught:
            async with open_video_plugins(
                {"internal_api": INTERNAL_API, "shot_video": {}},
                internal_transport=httpx.MockTransport(unreachable),
            ):
                pytest.fail("unreachable should raise")
        assert type(err).__name__ in str(caught.value)

    # Probe rebasing, client cleanup, and late-bound video model connection
    probe_srv = Server()
    internal = "https://bucket.oss-ap-southeast-1-internal.aliyuncs.com"
    cfg = {
        "internal_api": INTERNAL_API,
        "oss": {
            "public_url_base": "https://bucket.oss-ap-southeast-1.aliyuncs.com",
            "internal_url_base": internal,
        },
    }
    async with open_video_plugins(
        cfg, internal_transport=probe_srv.transport(), outbound_transport=probe_srv.transport()
    ) as bind:
        ws = cast("Workspace[Any]", bind(_host())["workspace"].from_spec())
        await ws.probe.image_info(IMAGE_URL)
    assert (
        str(probe_srv.seen[0].url) == f"{internal}/style.jpg?x-oss-process=image/info"
        and "authorization" not in probe_srv.seen[0].headers
    )
    with pytest.raises(RuntimeError, match="closed"):
        await ws.probe.image_info(IMAGE_URL)

    seen: list[httpx.Request] = []
    conns = FakeModelConnections()
    resp = httpx.Response(
        200,
        json={
            "status": "completed",
            "output": [{"content": [{"type": "output_text", "text": "## 拆解"}]}],
        },
    )
    async with open_video_plugins(
        {}, outbound_transport=httpx.MockTransport(lambda r: (seen.append(r), resp)[1])
    ) as bind:
        video = cast("Video[Any]", bind(_host(conns))["video"].from_spec())
        assert conns.asked == []
        conns.connections[(DECLARATION, MODEL)] = ARK
        assert (
            await video.understanding.parse("https://cdn.test/ref.mp4", model_group="mkt")
            == "## 拆解"
        )
    assert conns.asked == [(DECLARATION, MODEL, "mkt")] and (
        str(seen[0].url),
        seen[0].headers["Authorization"],
    ) == (ARK.responses_url, "Bearer sk-test-ark")

    # Config validation, secret masking, missing env secret
    for bad_cfg, match in (
        ({"shot_video": {}}, "internal_api"),
        ({"video_breakdown": {}}, "internal_api"),
        ({"unknown": {}}, "unknown"),
        ({"internal_api": {**INTERNAL_API, "token_env": "lower_case"}}, "token_env"),
        ({"shot_video": {"dev_attempts": 0}, "internal_api": INTERNAL_API}, "dev_attempts"),
        ({"video": {}}, r"video 段已去掉.*从 plugins\.config 里删掉它"),
    ):
        with pytest.raises(ValidationError, match=match):
            async with open_video_plugins(bad_cfg):
                pytest.fail("malformed config should raise")
    with pytest.raises(ValidationError) as leaked:
        async with open_video_plugins({"internal_api": {**INTERNAL_API, "token": TOKEN}}):
            pytest.fail("raw token should raise")
    assert "internal_api.token" in str(leaked.value) and TOKEN not in str(leaked.value)
    monkeypatch.delenv("RUNTIME_INTERNAL_TOKEN")
    with pytest.raises(RuntimeError, match="环境变量 RUNTIME_INTERNAL_TOKEN 没有设置"):
        async with open_video_plugins({"internal_api": INTERNAL_API}):
            pytest.fail("missing env secret should raise")
