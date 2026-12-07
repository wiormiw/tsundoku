"""The routes: probes, and speech to text in OpenAI's shape so callers need no change."""

import asyncio
import contextlib
import tempfile
from collections.abc import Awaitable
from typing import Annotated

from fastapi import APIRouter, Depends, Form, Request, Response, UploadFile
from pydantic import BaseModel

from transcriber.deps import EngineDep, LifecycleDep, SettingsDep, authorized
from transcriber.problems import ProblemError
from transcriber.worker import NotAudio

router = APIRouter()
CHUNK = 1024 * 1024


class Transcription(BaseModel):
    text: str


class Status(BaseModel):
    status: str


@router.get("/healthz", operation_id="healthz")
async def healthz() -> Status:
    # Liveness: the loop answers. Never the model: restarting a busy process fixes nothing.
    return Status(status="ok")


@router.get("/readyz", operation_id="readyz")
async def readyz(lifecycle: LifecycleDep, response: Response) -> Status:
    if lifecycle.ready:
        return Status(status="ready")
    response.status_code = 503
    return Status(status="stopping" if lifecycle.stopping else "starting")


async def _until_gone(request: Request) -> None:
    # The body is read, so the next message is the client leaving (or the response ending).
    while (await request.receive())["type"] != "http.disconnect":
        pass


async def _unless_gone[T](request: Request, work: Awaitable[T]) -> T:
    """`work`, cancelled if the client hangs up first: nobody is waiting for its answer."""
    job = asyncio.ensure_future(work)
    gone = asyncio.ensure_future(_until_gone(request))
    try:
        await asyncio.wait({job, gone}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        gone.cancel()
        if not job.done():
            job.cancel()
            # cancel() only asks: until the job has run its cleanup it is neither done nor
            # cancelled, and reading it raises InvalidStateError.
            with contextlib.suppress(asyncio.CancelledError):
                await job
    if job.cancelled():
        # Nobody reads it; it keeps the hang-up out of the error log and off the 500s.
        raise ProblemError(499, "common.request.cancelled", "Cancelled", "The client hung up.")
    return job.result()


@router.post(
    "/v1/audio/transcriptions",
    operation_id="create_transcription",
    dependencies=[Depends(authorized)],
)
async def create_transcription(
    request: Request,
    settings: SettingsDep,
    engine: EngineDep,
    file: UploadFile,
    model: Annotated[str | None, Form()] = None,
) -> Transcription:
    """The `model` callers send is accepted and ignored: the model is this service's setting."""
    with tempfile.NamedTemporaryFile(suffix="-upload") as copy:
        size = 0
        # Copied in chunks and counted, so an endless upload is cut off instead of filling the disk.
        while chunk := await file.read(CHUNK):
            size += len(chunk)
            if size > settings.max_upload_bytes:
                detail = f"At most {settings.max_upload_bytes} bytes."
                raise ProblemError(413, "common.request.payload_too_large", "Too large", detail)
            copy.write(chunk)
        copy.flush()
        if size == 0:
            raise ProblemError(400, "transcriber.empty", "Bad request", "The file is empty.")
        try:
            async with asyncio.timeout(settings.timeout_s):
                text = await _unless_gone(request, engine.transcribe(copy.name))
        except TimeoutError as error:
            detail = f"Not done in {settings.timeout_s:g} s; the work was stopped."
            raise ProblemError(504, "transcriber.timeout", "Timed out", detail) from error
        except NotAudio as error:
            raise ProblemError(400, "transcriber.not_audio", "Bad request", "No sound.") from error
    return Transcription(text=text)
