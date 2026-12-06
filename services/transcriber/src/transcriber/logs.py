"""Logs as JSON lines, in the API's shape (`time`, `level`, `service`, `msg`, then the context), so
one pipeline reads both. Library logs (uvicorn) go through loguru too, and the request id rides on
every line through loguru's context."""

import json
import logging
import sys
from typing import TYPE_CHECKING

from loguru import logger

if TYPE_CHECKING:
    from loguru import Message, Record

SERVICE = "tsundoku-transcriber"


def _line(record: Record) -> str:
    entry = {
        "time": record["time"].isoformat(),
        "level": record["level"].name.lower(),
        "service": SERVICE,
        "msg": record["message"],
        **record["extra"],
    }
    if record["exception"] is not None:
        error = record["exception"]
        entry["err"] = {
            "type": error.type.__name__ if error.type else None,
            "message": str(error.value),
        }
    return json.dumps(entry, default=str)


def _json_sink(message: Message) -> None:
    sys.stdout.write(_line(message.record) + "\n")
    sys.stdout.flush()  # a pipe is block-buffered: a line must not wait for the next 8 KB
    # Stack traces for the people reading the logs, never for the client.
    if message.record["exception"] is not None:
        sys.stderr.write(str(message.record["exception"]))


class _ToLoguru(logging.Handler):
    """Sends a standard-library log record (uvicorn's, a library's) into loguru."""

    def emit(self, record: logging.LogRecord) -> None:
        level: str | int
        try:
            level = logger.level(record.levelname).name
        except ValueError:
            level = record.levelno
        logger.opt(depth=6, exception=record.exc_info).log(level, record.getMessage())


def configure_logging(level: str, as_json: bool) -> None:
    logger.remove()
    if as_json:
        logger.add(_json_sink, level=level)
    else:
        logger.add(sys.stderr, level=level)
    logging.basicConfig(handlers=[_ToLoguru()], level=0, force=True)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        logging.getLogger(name).handlers = [_ToLoguru()]
        logging.getLogger(name).propagate = False
