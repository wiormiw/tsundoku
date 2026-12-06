"""The model's processes. A thread cannot be stopped, a process can: a transcription that times out,
whose caller went away, or that is running at shutdown is killed and its process replaced, so no
abandoned work holds the CPU. One process per slot, each with its own copy of the model, so killing
one never touches another's work.
"""

import asyncio
import multiprocessing
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any, Protocol

from loguru import logger

from transcriber.problems import ProblemError
from transcriber.settings import Settings


class Engine(Protocol):
    async def start(self) -> None: ...
    async def transcribe(self, path: str) -> str: ...
    async def close(self) -> None: ...


class ProcessEngine:
    def __init__(
        self,
        concurrency: int,
        load: Callable[..., None],
        load_args: tuple[Any, ...],
        work: Callable[[str], str],
        ready: Callable[[], int],
    ) -> None:
        self._concurrency = concurrency
        self._load, self._load_args, self._work, self._ready = load, load_args, work, ready
        self._free: asyncio.Queue[ProcessPoolExecutor] = asyncio.Queue()
        self._all: set[ProcessPoolExecutor] = set()

    def _spawn(self) -> ProcessPoolExecutor:
        # forkserver (3.14's default on Linux, named so it stays so): fork from a process with an
        # event loop and threads can deadlock the child.
        slot = ProcessPoolExecutor(
            max_workers=1,
            mp_context=multiprocessing.get_context("forkserver"),
            initializer=self._load,
            initargs=self._load_args,
        )
        self._all.add(slot)
        return slot

    async def start(self) -> None:
        """Loads the model in every process before the service says it is ready."""
        loop = asyncio.get_running_loop()
        for _ in range(self._concurrency):
            slot = self._spawn()
            pid = await loop.run_in_executor(slot, self._ready)
            logger.info("model loaded", pid=pid)
            self._free.put_nowait(slot)

    def _kill(self, slot: ProcessPoolExecutor) -> ProcessPoolExecutor:
        self._all.discard(slot)
        slot.terminate_workers()
        # The next job pays for loading the model; nobody waits here.
        return self._spawn()

    async def transcribe(self, path: str) -> str:
        slot = await self._free.get()
        try:
            job = asyncio.get_running_loop().run_in_executor(slot, self._work, path)
            try:
                return await job
            except BrokenProcessPool as error:
                logger.error("worker died")
                slot = self._kill(slot)
                raise ProblemError(
                    503, "transcriber.worker_failed", "Unavailable", "The worker died.", 5
                ) from error
            except asyncio.CancelledError:
                # A timeout, the caller gone or shutdown: the process would work on, so it goes.
                # (Not `job.done()`: cancelling the task has already cancelled `job`.)
                logger.warning("transcription abandoned; worker killed")
                slot = self._kill(slot)
                raise
        finally:
            self._free.put_nowait(slot)

    async def close(self) -> None:
        for slot in list(self._all):
            slot.terminate_workers()
            # Joins the dead process and frees the pool's semaphores before the interpreter exits.
            await asyncio.to_thread(slot.shutdown, wait=True, cancel_futures=True)
        self._all.clear()


def process_engine(settings: Settings) -> ProcessEngine:
    from transcriber import worker

    args = (settings.model, settings.device, settings.compute_type, settings.cpu_threads)
    return ProcessEngine(settings.concurrency, worker.load, args, worker.transcribe, worker.pid)
