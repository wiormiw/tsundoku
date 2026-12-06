"""One error format, the API's problem+json (RFC 9457) with a stable `code` and the request id.

Deliberate failures are `ProblemError`s raised anywhere and rendered here; anything else is a bug,
logged with its stack and answered 500 without a word of its message.
"""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from loguru import logger
from starlette.exceptions import HTTPException

from transcriber.context import request_id

PROBLEM_TYPE = "urn:tsundoku:problem:"
MEDIA_TYPE = "application/problem+json"


class ProblemError(Exception):
    def __init__(
        self, status: int, code: str, title: str, detail: str, retry_after_s: int | None = None
    ) -> None:
        super().__init__(detail)
        self.status = status
        self.code = code
        self.title = title
        self.detail = detail
        self.retry_after_s = retry_after_s


def _render(problem: ProblemError) -> JSONResponse:
    body = {
        "type": PROBLEM_TYPE + problem.code,
        "title": problem.title,
        "status": problem.status,
        "detail": problem.detail,
        "code": problem.code,
        "requestId": request_id.get(),
    }
    headers = {} if problem.retry_after_s is None else {"retry-after": str(problem.retry_after_s)}
    return JSONResponse(body, status_code=problem.status, media_type=MEDIA_TYPE, headers=headers)


def install(app: FastAPI) -> None:
    async def on_problem(_: Request, error: Exception) -> JSONResponse:
        assert isinstance(error, ProblemError)  # noqa: S101 - registered for this class only
        # A client's mistake is the API working: info, not error.
        logger.log("INFO" if error.status < 500 else "ERROR", error.detail, code=error.code)
        return _render(error)

    async def on_invalid(_: Request, error: Exception) -> JSONResponse:
        assert isinstance(error, RequestValidationError)  # noqa: S101
        # Field names only: a message can echo the value it refused.
        fields = sorted({".".join(str(p) for p in e["loc"]) for e in error.errors()})
        detail = f"invalid: {', '.join(fields)}"
        return _render(ProblemError(400, "common.request.validation_failed", "Bad request", detail))

    async def on_http(_: Request, error: Exception) -> JSONResponse:
        assert isinstance(error, HTTPException)  # noqa: S101
        code = "common.route.not_found" if error.status_code == 404 else "common.request.refused"
        return _render(ProblemError(error.status_code, code, "Refused", str(error.detail)))

    async def on_bug(_: Request, error: Exception) -> JSONResponse:
        logger.opt(exception=error).error("unhandled error")
        detail = "An unexpected error occurred. The request id identifies it in the logs."
        return _render(ProblemError(500, "common.server.unexpected", "Unexpected error", detail))

    app.add_exception_handler(ProblemError, on_problem)
    app.add_exception_handler(RequestValidationError, on_invalid)
    app.add_exception_handler(HTTPException, on_http)
    app.add_exception_handler(Exception, on_bug)
