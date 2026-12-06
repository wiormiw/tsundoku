"""The process entry, the only place that starts a server: `transcriber` (or `python -m
transcriber`). Readiness turns false the moment SIGTERM arrives, before uvicorn begins its drain."""

import sys

import uvicorn
from loguru import logger

from transcriber.app import create_app
from transcriber.lifecycle import Lifecycle
from transcriber.logs import configure_logging
from transcriber.settings import Settings


class _Server(uvicorn.Server):
    def __init__(self, config: uvicorn.Config, lifecycle: Lifecycle) -> None:
        super().__init__(config)
        self._lifecycle = lifecycle

    def handle_exit(self, sig: int, frame: object) -> None:
        self._lifecycle.begin_stopping(f"signal {sig}")
        super().handle_exit(sig, frame)  # type: ignore[arg-type]


def run() -> None:
    settings = Settings()
    configure_logging(settings.log_level, settings.log_json)
    lifecycle = Lifecycle(settings.shutdown_timeout_s)
    config = uvicorn.Config(
        create_app(settings, lifecycle),
        host=settings.host,
        port=settings.port,
        timeout_graceful_shutdown=int(settings.graceful_shutdown_s),
        log_config=None,
        access_log=False,
    )
    logger.info("starting", model=settings.model, concurrency=settings.concurrency)
    server = _Server(config, lifecycle)
    server.run()
    if not server.started:
        sys.exit(1)  # the model never loaded (uvicorn logged why): an orchestrator must see it


if __name__ == "__main__":
    run()
