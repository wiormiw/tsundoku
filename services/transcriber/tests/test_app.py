import threading
import time

from fastapi.testclient import TestClient

from transcriber.app import NotAudio, Settings, create_app


def client(**settings) -> TestClient:
    calls: list[str] = []

    def load(_settings: Settings):
        def transcribe(path: str) -> str:
            calls.append(path)
            return "hello there"

        return transcribe

    app = create_app(Settings(**settings), load)
    test = TestClient(app)
    test.calls = calls
    return test


def send(test: TestClient, data: bytes = b"sound", **headers) -> object:
    files = {"file": ("a.m4a", data, "audio/mp4")}
    return test.post("/v1/audio/transcriptions", files=files, data={"model": "x"}, headers=headers)


def test_answers_as_openai_does():
    with client() as test:
        answer = send(test)
        assert answer.status_code == 200
        assert answer.json() == {"text": "hello there"}


def test_a_key_is_checked_when_one_is_set():
    with client(api_key="secret") as test:
        assert send(test).status_code == 401
        assert send(test, authorization="Bearer wrong").status_code == 401
        assert send(test, authorization="Bearer secret").status_code == 200


def test_too_big_or_empty_files_are_refused_before_the_model_sees_them():
    with client(max_upload_bytes=10) as test:
        assert send(test, b"x" * 11).status_code == 413
        assert send(test, b"").status_code == 400
        assert test.calls == []


def test_one_transcription_at_a_time_and_health_answers_meanwhile():
    running = 0
    most = 0
    lock = threading.Lock()

    def load(_settings):
        def transcribe(_path):
            nonlocal running, most
            with lock:
                running += 1
                most = max(most, running)
            time.sleep(0.2)
            with lock:
                running -= 1
            return "ok"

        return transcribe

    with TestClient(create_app(Settings(concurrency=1), load)) as test:
        threads = [threading.Thread(target=send, args=(test,)) for _ in range(3)]
        for t in threads:
            t.start()
        time.sleep(0.05)
        assert test.get("/healthz").status_code == 200
        for t in threads:
            t.join()
    assert most == 1


def test_a_file_without_sound_is_the_callers_mistake():
    def load(_settings):
        def transcribe(_path):
            raise NotAudio(_path)

        return transcribe

    with TestClient(create_app(Settings(), load)) as test:
        assert send(test).status_code == 400
