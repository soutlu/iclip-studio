from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from datetime import datetime, timedelta

import pytest
import structlog

from iclip.app.logging import QUIET_LOGGERS, LogFormat, configure_logging


@pytest.fixture(autouse=True)
def restore_logging() -> Iterator[None]:
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    quiet = {name: logging.getLogger(name).level for name in QUIET_LOGGERS}
    try:
        yield
    finally:
        root.handlers[:] = handlers
        root.setLevel(level)
        for name, saved in quiet.items():
            logging.getLogger(name).setLevel(saved)
        structlog.reset_defaults()
        structlog.contextvars.clear_contextvars()


def _access(path: str, status: int, method: str = "GET") -> None:
    logging.getLogger("uvicorn.access").info(
        '%s - "%s %s HTTP/%s" %d', "127.0.0.1:50000", method, path, "1.1", status
    )


def _noise_and_preview_events(capsys: pytest.CaptureFixture[str], fmt: LogFormat) -> list[str]:
    configure_logging("INFO", fmt, token_path_prefixes=("/final-cut/preview",))
    _access("/healthz", 200)
    _access("/healthz", 503)
    ws = logging.getLogger("uvicorn.error")
    ws.info('%s - "WebSocket %s" [accepted]', "127.0.0.1:50000", "/ws")
    ws.info("connection open")
    ws.info("connection closed")
    logging.getLogger("procrastinate.worker").info("Starting job")
    logging.getLogger("procrastinate.worker").warning("Job failed")
    logging.getLogger("watchfiles.main").info("%d change%s detected", 3, "s")
    _access("/final-cut/preview/ticket-1/files/index.html", 404)
    _access("/final-cut/preview/ticket-1", 404)
    _access("/conversations/c1/final-cut/preview", 200, "POST")
    lines = capsys.readouterr().err.splitlines()
    return [json.loads(line)["event"] for line in lines] if fmt == "json" else lines


BOTH_FORMATS = [pytest.param("console", id="console"), pytest.param("json", id="json")]


def test_json_keeps_routine_access_and_lifecycle_lines(
    capsys: pytest.CaptureFixture[str],
) -> None:
    configure_logging("INFO", "json")
    _access("/conversations", 200)
    logging.getLogger("uvicorn.error").info("Waiting for application startup.")
    access, lifecycle = (json.loads(line) for line in capsys.readouterr().err.splitlines())
    assert access["event"] == '127.0.0.1:50000 - "GET /conversations HTTP/1.1" 200'
    assert lifecycle["event"] == "Waiting for application startup."


def test_json_lines_keep_iso_utc_and_carry_request_context(
    capsys: pytest.CaptureFixture[str],
) -> None:
    configure_logging("INFO", "json")
    structlog.contextvars.bind_contextvars(request_id="req-1")
    structlog.stdlib.get_logger("iclip.test").warning("捡回中断的生成任务", count=2)
    (ours,) = (json.loads(line) for line in capsys.readouterr().err.splitlines())
    assert (ours["event"], ours["count"], ours["logger"], ours["level"], ours["request_id"]) == (
        "捡回中断的生成任务",
        2,
        "iclip.test",
        "warning",
        "req-1",
    )
    assert ours["timestamp"].endswith("Z") and datetime.fromisoformat(
        ours["timestamp"]
    ).utcoffset() == timedelta(0)


@pytest.mark.parametrize("fmt", BOTH_FORMATS)
def test_routine_noise_is_dropped_in_both_formats(
    capsys: pytest.CaptureFixture[str], fmt: LogFormat
) -> None:
    lines = _noise_and_preview_events(capsys, fmt)
    err = "\n".join(lines)
    assert (
        len(lines) == 6
        and '"GET /healthz HTTP/1.1" 503' in err
        and '"GET /healthz HTTP/1.1" 200' not in err
    )
    assert (
        '"WebSocket /ws" [accepted]' in err
        and "connection open" not in err
        and "Job failed" in err
        and "Starting job" not in err
        and "changes detected" not in err
    )


@pytest.mark.parametrize("fmt", BOTH_FORMATS)
def test_token_in_the_path_is_masked_in_both_formats(
    capsys: pytest.CaptureFixture[str], fmt: LogFormat
) -> None:
    err = "\n".join(_noise_and_preview_events(capsys, fmt))
    assert "ticket-1" not in err and '"/final-cut/preview/***/files/index.html' not in err
    assert '"GET /final-cut/preview/***/files/index.html HTTP/1.1" 404' in err
    assert '"GET /final-cut/preview/*** HTTP/1.1" 404' in err
    assert '"POST /conversations/c1/final-cut/preview HTTP/1.1" 200' in err


@pytest.mark.parametrize("fmt", BOTH_FORMATS)
def test_consent_request_id_is_masked_keeping_the_action_and_authorize_drops_its_query(
    capsys: pytest.CaptureFixture[str], fmt: LogFormat
) -> None:
    configure_logging(
        "INFO",
        fmt,
        token_path_prefixes=("/final-cut/preview", "/oauth/requests"),
        query_stripped_paths=("/authorize",),
    )
    _access("/oauth/requests/Req-1_secret", 404)
    _access("/oauth/requests/Req-1_secret%3Aapprove", 200, "POST")
    _access("/oauth/requests/Req-1_secret:deny", 404, "POST")
    _access("/authorize?client_id=c1&state=state-secret&code_challenge=challenge-secret", 400)
    _access("/authorize/extra?client_id=c1", 404)
    _access("/final-cut/preview/eyJvIjoiMSJ9.c2lnX-1/files/index.html", 404)
    lines = capsys.readouterr().err.splitlines()
    err = (
        "\n".join(json.loads(line)["event"] for line in lines)
        if fmt == "json"
        else "\n".join(lines)
    )

    assert "secret" not in err and "eyJvIjoiMSJ9" not in err
    assert '"GET /oauth/requests/*** HTTP/1.1" 404' in err
    assert '"POST /oauth/requests/***:approve HTTP/1.1" 200' in err
    assert '"POST /oauth/requests/***:deny HTTP/1.1" 404' in err
    assert '"GET /authorize HTTP/1.1" 400' in err
    assert '"GET /authorize/extra?client_id=c1 HTTP/1.1" 404' in err
    assert '"GET /final-cut/preview/***/files/index.html HTTP/1.1" 404' in err
