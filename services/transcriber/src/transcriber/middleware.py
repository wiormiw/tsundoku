"""The request context: an id for every request (the caller's if it sent a sane one), on every log
line and on the response, and one access line when it ends. Pure ASGI: `BaseHTTPMiddleware` runs
the app in another task and breaks context variables and cancellation."""

import re
import time
import uuid

from loguru import logger
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from transcriber.context import request_id

HEADER = b"x-request-id"
# A caller's id goes into logs: short and plain, or it is replaced.
_SANE = re.compile(rb"^[A-Za-z0-9._-]{1,64}$")
# Probe noise.
_QUIET = {"/healthz", "/readyz"}


class RequestContext:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        given = dict(scope["headers"]).get(HEADER, b"")
        rid = given.decode() if _SANE.match(given) else str(uuid.uuid7())
        token = request_id.set(rid)
        began = time.perf_counter()
        status = 500

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message["headers"] = [*message.get("headers", []), (HEADER, rid.encode())]
            await send(message)

        try:
            with logger.contextualize(requestId=rid):
                try:
                    await self.app(scope, receive, send_with_id)
                finally:
                    if scope["path"] not in _QUIET:
                        logger.info(
                            "request",
                            method=scope["method"],
                            path=scope["path"],
                            status=status,
                            ms=round((time.perf_counter() - began) * 1000, 1),
                        )
        finally:
            request_id.reset(token)
