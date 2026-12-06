"""Speech to text on this machine, answering as OpenAI's API does so callers need no change.

`POST /v1/audio/transcriptions` takes a multipart `file` (any format ffmpeg reads, which
faster-whisper bundles through PyAV) and answers `{"text": "..."}`. The `model` field callers
send is accepted and ignored: the model is this service's setting.
"""

import asyncio
import hmac
import tempfile
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Protocol

from fastapi import Depends, FastAPI, Form, Header, HTTPException, Request, UploadFile
from pydantic import BaseModel
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="TRANSCRIBER_")

    # tiny, base, small, medium, large-v3, turbo: bigger is better and slower. small runs at a
    # few times real speed on a laptop CPU.
    model: str = "small"
    device: str = "cpu"
    # int8 on a CPU: about half the memory and twice the speed of float32, at a small loss.
    compute_type: str = "int8"
    # Empty: no key needed (the service listens on a private network only).
    api_key: str = ""
    max_upload_bytes: int = 25 * 1024 * 1024
    # Transcriptions at once; each uses every core it is given, so more only queue in memory.
    concurrency: int = 1


class NotAudio(ValueError):
    """The upload has no sound in it: the caller's mistake, answered 400."""


class Transcriber(Protocol):
    def __call__(self, path: str) -> str: ...


class Transcription(BaseModel):
    text: str


def whisper(settings: Settings) -> Transcriber:
    """The real model, loaded once; a few seconds and some hundred MB, so it is done at start."""
    from faster_whisper import WhisperModel

    model = WhisperModel(settings.model, device=settings.device, compute_type=settings.compute_type)

    def transcribe(path: str) -> str:
        import av

        # Checked first: given no sound, the model fails deep inside (an IndexError), not clearly.
        try:
            with av.open(path) as container:
                if not container.streams.audio:
                    raise NotAudio(path)
        except av.error.FFmpegError as error:
            raise NotAudio(path) from error
        # vad_filter drops silence, which also stops the model inventing text over it.
        segments, _info = model.transcribe(path, vad_filter=True)
        return " ".join(segment.text.strip() for segment in segments).strip()

    return transcribe


def create_app(
    settings: Settings | None = None,
    load: Callable[[Settings], Transcriber] = whisper,
) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.transcribe = load(settings)
        app.state.slots = asyncio.Semaphore(settings.concurrency)
        yield

    app = FastAPI(title="transcriber", lifespan=lifespan)

    def authorized(authorization: Annotated[str | None, Header()] = None) -> None:
        if not settings.api_key:
            return
        given = (authorization or "").removeprefix("Bearer ")
        # Constant time: the comparison must not tell how much of a guess was right.
        if not hmac.compare_digest(given.encode(), settings.api_key.encode()):
            raise HTTPException(401, "a bearer key is needed")

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    @app.post(
        "/v1/audio/transcriptions",
        dependencies=[Depends(authorized)],
        response_model=Transcription,
    )
    async def transcriptions(
        request: Request,
        file: UploadFile,
        model: Annotated[str | None, Form()] = None,
    ) -> Transcription:
        # Copied in chunks and counted, so an endless upload is cut off instead of filling the disk.
        with tempfile.NamedTemporaryFile(suffix=f"-{file.filename or 'audio'}") as copy:
            size = 0
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > settings.max_upload_bytes:
                    raise HTTPException(413, f"at most {settings.max_upload_bytes} bytes")
                copy.write(chunk)
            copy.flush()
            if size == 0:
                raise HTTPException(400, "the file is empty")
            async with request.app.state.slots:
                # Seconds of CPU: off the event loop, so /healthz still answers.
                try:
                    text = await asyncio.to_thread(request.app.state.transcribe, copy.name)
                except NotAudio as error:
                    raise HTTPException(400, "the file is not audio") from error
        return Transcription(text=text)

    return app
