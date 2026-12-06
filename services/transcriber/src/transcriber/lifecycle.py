"""Readiness, and shutdown in reverse order of startup within one time limit.

Readiness is false until `mark_ready()` and from the moment shutdown begins (the signal, not the end
of the drain), so a load balancer stops sending work while what is in flight finishes. A step that
fails or hangs does not stop the ones after it.
"""

import asyncio
from collections.abc import Awaitable, Callable

from loguru import logger


class Lifecycle:
    def __init__(self, timeout_s: float) -> None:
        self._timeout_s = timeout_s
        self._steps: list[tuple[str, Callable[[], Awaitable[object]]]] = []
        self._ready = False
        self._stopping = False

    @property
    def ready(self) -> bool:
        return self._ready and not self._stopping

    @property
    def stopping(self) -> bool:
        return self._stopping

    def mark_ready(self) -> None:
        self._ready = True
        logger.info("ready")

    def begin_stopping(self, reason: str) -> None:
        if not self._stopping:
            self._stopping = True
            logger.info("draining", reason=reason)

    def on_shutdown(self, name: str, step: Callable[[], Awaitable[object]]) -> None:
        self._steps.append((name, step))

    async def shutdown(self) -> None:
        self.begin_stopping("shutdown")
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self._timeout_s
        for name, step in reversed(self._steps):
            try:
                async with asyncio.timeout_at(deadline):
                    await step()
                logger.info("closed", resource=name)
            except TimeoutError:
                logger.error("close timed out", resource=name)
            except Exception:
                logger.exception("close failed", resource=name)
        self._steps.clear()
        logger.info("stopped")
