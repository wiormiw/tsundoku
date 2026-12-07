import asyncio
import json
import threading
import time
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr

from transcriber.app import create_app
from transcriber.lifecycle import Lifecycle
from transcriber.settings import Settings
from transcriber.worker import NotAudio


class FakeEngine:
    """The real engine's contract without processes; remembers what it was given."""

    def __init__(self, answer: str = "hello there", delay_s: float = 0.0) -> None:
        self.answer, self.delay_s = answer, delay_s
        self.calls: list[str] = []
        self.cancelled = threading.Event()
        self.closed = False

    async def start(self) -> None: ...

    async def transcribe(self, path: str) -> str:
        self.calls.append(path)
        try:
            await asyncio.sleep(self.delay_s)
        except asyncio.CancelledError:
            self.cancelled.set()
            raise
        if self.answer == "silence":
            raise NotAudio(path)
        return self.answer

    async def close(self) -> None:
        self.closed = True


@pytest.fixture
def make() -> Iterator[object]:
    clients: list[TestClient] = []

    def build(engine: FakeEngine | None = None, **settings: object) -> TestClient:
        fake = engine or FakeEngine()
        app = create_app(Settings(**settings), engine=lambda _: fake)  # type: ignore[arg-type]
        client = TestClient(app, raise_server_exceptions=False).__enter__()
        client.engine = fake  # type: ignore[attr-defined]
        clients.append(client)
        return client

    yield build
    for client in clients:
        client.__exit__(None, None, None)


def send(client: TestClient, data: bytes = b"sound", **headers: str) -> object:
    files = {"file": ("a.m4a", data, "audio/mp4")}
    return client.post(
        "/v1/audio/transcriptions", files=files, data={"model": "x"}, headers=headers
    )


def test_answers_as_openai_does_with_a_request_id(make) -> None:  # type: ignore[no-untyped-def]
    client = make()
    answer = send(client, **{"x-request-id": "abc-1"})
    assert answer.status_code == 200
    assert answer.json() == {"text": "hello there"}
    assert answer.headers["x-request-id"] == "abc-1"
    made = send(client, **{"x-request-id": "no spaces or\nnewlines"})
    assert made.headers["x-request-id"] != "no spaces or\nnewlines"


def test_failures_are_problems_in_the_apis_shape(make) -> None:  # type: ignore[no-untyped-def]
    client = make(FakeEngine("silence"), max_upload_bytes=10, api_key=SecretStr("k"))
    key = {"authorization": "Bearer k"}
    for data, status, code in [
        (b"sound", 400, "transcriber.not_audio"),
        (b"", 400, "transcriber.empty"),
        (b"x" * 11, 413, "common.request.payload_too_large"),
    ]:
        answer = send(client, data, **key)
        body = answer.json()
        assert (answer.status_code, body["code"]) == (status, code)
        assert answer.headers["content-type"] == "application/problem+json"
        assert body["requestId"] == answer.headers["x-request-id"]
    assert send(client).json()["code"] == "auth.key.invalid"
    assert send(client, authorization="Bearer wrong").status_code == 401
    missing = client.post("/v1/audio/transcriptions", headers=key)
    assert (missing.status_code, missing.json()["detail"]) == (400, "invalid: body.file")


def test_too_slow_is_a_504_and_the_work_is_cancelled(make) -> None:  # type: ignore[no-untyped-def]
    client = make(FakeEngine(delay_s=5), timeout_s=0.2)
    answer = send(client)
    assert (answer.status_code, answer.json()["code"]) == (504, "transcriber.timeout")
    assert client.engine.cancelled.wait(1)


def test_readiness_follows_the_lifecycle_and_shutdown_closes_the_engine() -> None:
    lifecycle = Lifecycle(timeout_s=1)
    fake = FakeEngine()
    app = create_app(Settings(), lifecycle, engine=lambda _: fake)  # type: ignore[arg-type,return-value]
    with TestClient(app) as client:
        assert client.get("/readyz").json() == {"status": "ready"}
        lifecycle.begin_stopping("SIGTERM")
        stopping = client.get("/readyz")
        assert (stopping.status_code, stopping.json()) == (503, {"status": "stopping"})
        assert client.get("/healthz").status_code == 200
    assert fake.closed


def test_logs_are_json_lines_with_the_request_id(capsys) -> None:  # type: ignore[no-untyped-def]
    from transcriber.logs import configure_logging

    configure_logging("INFO", as_json=True)
    with TestClient(create_app(Settings(), engine=lambda _: FakeEngine())) as client:  # type: ignore[arg-type,return-value]
        send(client, **{"x-request-id": "log-1"})
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    request = next(line for line in lines if line["msg"] == "request")
    assert request["requestId"] == "log-1"
    assert request["status"] == 200 and request["path"] == "/v1/audio/transcriptions"
    assert all(line["service"] == "tsundoku-transcriber" for line in lines)


def test_a_client_that_hangs_up_cancels_the_work(capsys) -> None:  # type: ignore[no-untyped-def]
    import socket

    import uvicorn

    from transcriber.logs import configure_logging

    configure_logging("INFO", as_json=True)
    fake = FakeEngine(delay_s=30)
    app = create_app(Settings(), engine=lambda _: fake)  # type: ignore[arg-type,return-value]
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_config=None, lifespan="on"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    body = (
        b'--b\r\nContent-Disposition: form-data; name="file"; filename="a"\r\n\r\n'
        b"sound\r\n--b--\r\n"
    )
    head = (
        f"POST /v1/audio/transcriptions HTTP/1.1\r\nHost: x\r\n"
        f"Content-Type: multipart/form-data; boundary=b\r\nContent-Length: {len(body)}\r\n\r\n"
    ).encode()
    with socket.create_connection(("127.0.0.1", port)) as sock:
        sock.sendall(head + body)
        while not fake.calls:
            time.sleep(0.01)
    assert fake.cancelled.wait(2)
    server.should_exit = True
    thread.join(5)
    # The hang-up is no failure of ours: no unhandled error, no 500 in the request line.
    lines = [
        json.loads(line) for line in capsys.readouterr().out.splitlines() if line.startswith("{")
    ]
    assert not [line for line in lines if line["level"] == "error"]
    assert [line for line in lines if line["msg"] == "request"]
    assert all(line.get("status") != 500 for line in lines)
