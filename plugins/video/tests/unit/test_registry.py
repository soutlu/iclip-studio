from __future__ import annotations

from collections.abc import Callable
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
INTERNAL_OSS = "https://bucket.oss-ap-southeast-1-internal.aliyuncs.com"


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


async def _everything(srv: Server | None = None) -> PluginRegistry:
    return await _reg({"internal_api": INTERNAL_API, "video_breakdown": {}, "shot_video": {}}, srv)


async def _probed_workspace(probe_srv: Server) -> Workspace[Any]:
    cfg = {
        "internal_api": INTERNAL_API,
        "oss": {
            "public_url_base": "https://bucket.oss-ap-southeast-1.aliyuncs.com",
            "internal_url_base": INTERNAL_OSS,
        },
    }
    async with open_video_plugins(
        cfg, internal_transport=probe_srv.transport(), outbound_transport=probe_srv.transport()
    ) as bind:
        ws = cast("Workspace[Any]", bind(_host())["workspace"].from_spec())
        await ws.probe.image_info(IMAGE_URL)
    return ws


async def test_without_optional_sections_only_the_always_on_plugins_are_registered() -> None:
    idle = Server()

    assert set(await _reg({}, idle)) == ALWAYS and idle.seen == []


async def test_each_optional_section_registers_its_plugin() -> None:
    reg = await _everything()

    assert set(reg) == ALWAYS | {"video_breakdown", "shot_video"}
    for name, plugin in reg.items():
        assert plugin.get_serialization_name() == name
        plugin.from_spec()


async def test_a_plugin_that_needs_the_backend_asks_it_for_its_services_with_the_token() -> None:
    srv = Server()

    await _everything(srv)

    (req,) = srv.seen
    assert (str(req.url), req.headers["authorization"]) == (
        f"http://server.test{SERVICES_PATH}",
        f"Bearer {TOKEN}",
    )


async def test_the_generate_tool_is_not_offered_to_the_agent() -> None:
    studio = (await _everything())["iclip_studio"].from_spec()

    assert (
        isinstance(studio, IclipStudio)
        and "check_film" in studio.get_toolset().tools
        and "generate_images" not in studio.get_toolset().tools
    )


async def test_video_breakdown_runs_in_the_background_and_requires_workspace() -> None:
    reg = await _everything()

    vb = reg["video_breakdown"].from_spec()

    assert (
        isinstance(vb, VideoBreakdownPlugin)
        and isinstance(vb.capabilities[0], VideoBreakdown)
        and isinstance(vb.capabilities[1], BackgroundTools)
    )
    assert reg["video_breakdown"].required_plugins() == ("workspace",)


@pytest.mark.parametrize(
    ("cfg", "bad_srv", "match"),
    (
        pytest.param(
            {"internal_api": INTERNAL_API, "shot_video": {}},
            lambda: Server(shot_video=False),
            r"后端 config\.yaml 要写 shot_video:",
            id="shot-video-service-off",
        ),
        pytest.param(
            {"internal_api": INTERNAL_API, "video_breakdown": {}},
            lambda: Server(video_breakdown=False),
            r"后端 config\.yaml 要写 iclip_studio 段，并开对象存储",
            id="video-breakdown-service-off",
        ),
        pytest.param(
            {"internal_api": INTERNAL_API, "shot_video": {}},
            lambda: Server(models=("gpt-image-2.5",)),
            f"出图工具要 {IMAGE_MODEL}.*gpt-image-2\\.5",
            id="without-its-image-model",
        ),
        pytest.param(
            {"internal_api": INTERNAL_API, "shot_video": {}},
            lambda: Server(status=401),
            "答 401",
            id="backend-error",
        ),
    ),
)
async def test_a_plugin_the_backend_cannot_serve_fails_at_startup_naming_the_fix(
    cfg: dict[str, Any], bad_srv: Callable[[], Server], match: str
) -> None:
    with pytest.raises(RuntimeError, match=match):
        await _reg(cfg, bad_srv())


async def test_both_missing_services_are_named_together() -> None:
    with pytest.raises(RuntimeError) as both:
        await _reg(
            {"internal_api": INTERNAL_API, "shot_video": {}, "video_breakdown": {}},
            Server(shot_video=False, video_breakdown=False),
        )
    assert "shot_video: {}" in str(both.value) and "iclip_studio" in str(both.value)


@pytest.mark.parametrize(
    "err",
    (
        pytest.param(httpx.ConnectError("refused"), id="connect"),
        pytest.param(httpx.ConnectTimeout("timed out"), id="timeout"),
    ),
)
async def test_an_unreachable_backend_fails_shot_video_at_startup(err: httpx.HTTPError) -> None:
    def unreachable(_req: httpx.Request) -> httpx.Response:
        raise err

    with pytest.raises(
        RuntimeError, match="shot_video 启动时要向后端取它开了哪些插件服务"
    ) as caught:
        async with open_video_plugins(
            {"internal_api": INTERNAL_API, "shot_video": {}},
            internal_transport=httpx.MockTransport(unreachable),
        ):
            pytest.fail("unreachable should raise")
    assert type(err).__name__ in str(caught.value)


async def test_the_media_probe_goes_through_the_plain_client_and_the_rebased_address() -> None:
    probe_srv = Server()

    await _probed_workspace(probe_srv)

    assert (
        str(probe_srv.seen[0].url) == f"{INTERNAL_OSS}/style.jpg?x-oss-process=image/info"
        and "authorization" not in probe_srv.seen[0].headers
    )


async def test_the_clients_are_closed_on_exit() -> None:
    ws = await _probed_workspace(Server())

    with pytest.raises(RuntimeError, match="closed"):
        await ws.probe.image_info(IMAGE_URL)


async def test_video_parses_through_the_hosts_connection_at_call_time() -> None:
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


@pytest.mark.parametrize(
    ("bad_cfg", "match"),
    (
        pytest.param({"shot_video": {}}, "internal_api", id="shot-video-without-internal-api"),
        pytest.param(
            {"video_breakdown": {}}, "internal_api", id="video-breakdown-without-internal-api"
        ),
        pytest.param({"unknown": {}}, "unknown", id="unknown-section"),
        pytest.param(
            {"internal_api": {**INTERNAL_API, "token_env": "lower_case"}},
            "token_env",
            id="lower-case-token-env",
        ),
        pytest.param(
            {"shot_video": {"dev_attempts": 0}, "internal_api": INTERNAL_API},
            "dev_attempts",
            id="zero-dev-attempts",
        ),
        pytest.param(
            {"video": {}}, r"video 段已去掉.*从 plugins\.config 里删掉它", id="video-section"
        ),
    ),
)
async def test_a_malformed_config_fails_on_entry(bad_cfg: dict[str, Any], match: str) -> None:
    with pytest.raises(ValidationError, match=match):
        async with open_video_plugins(bad_cfg):
            pytest.fail("malformed config should raise")


async def test_a_secret_pasted_into_the_config_is_not_echoed() -> None:
    with pytest.raises(ValidationError) as leaked:
        async with open_video_plugins({"internal_api": {**INTERNAL_API, "token": TOKEN}}):
            pytest.fail("raw token should raise")
    assert "internal_api.token" in str(leaked.value) and TOKEN not in str(leaked.value)


async def test_a_missing_secret_names_its_variable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("RUNTIME_INTERNAL_TOKEN")

    with pytest.raises(RuntimeError, match="环境变量 RUNTIME_INTERNAL_TOKEN 没有设置"):
        async with open_video_plugins({"internal_api": INTERNAL_API}):
            pytest.fail("missing env secret should raise")
