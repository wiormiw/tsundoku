import asyncio
import os
from pathlib import Path

import pytest

from tests import fake_work
from transcriber.engine import ProcessEngine
from transcriber.problems import ProblemError
from transcriber.worker import NotAudio


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


async def engine(tmp_path: Path, concurrency: int = 1) -> ProcessEngine:
    built = ProcessEngine(
        concurrency, fake_work.load, (str(tmp_path / "loaded"),), fake_work.work, fake_work.pid
    )
    await built.start()
    return built


def audio(tmp_path: Path, text: str) -> str:
    path = tmp_path / f"{text}.txt"
    path.write_text(text)
    return str(path)


def test_the_work_runs_in_a_process_that_loaded_the_model_first(tmp_path: Path) -> None:
    async def go() -> None:
        built = await engine(tmp_path)
        loaded = int((tmp_path / "loaded").read_text())
        assert await built.transcribe(audio(tmp_path, "hi")) == f"hi from {loaded}"
        await built.close()

    asyncio.run(go())


def test_work_given_up_on_is_killed_and_the_next_runs_in_a_fresh_process(tmp_path: Path) -> None:
    async def go() -> None:
        built = await engine(tmp_path)
        first = int((tmp_path / "loaded").read_text())
        with pytest.raises(TimeoutError):
            async with asyncio.timeout(0.5):
                await built.transcribe(audio(tmp_path, "slow"))
        for _ in range(50):
            if not alive(first):
                break
            await asyncio.sleep(0.05)
        assert not alive(first)
        answer = await built.transcribe(audio(tmp_path, "hi"))
        assert answer.startswith("hi from ") and answer != f"hi from {first}"
        await built.close()

    asyncio.run(go())


def test_a_dead_worker_is_a_503_and_is_replaced(tmp_path: Path) -> None:
    async def go() -> None:
        built = await engine(tmp_path)
        with pytest.raises(ProblemError) as died:
            await built.transcribe(audio(tmp_path, "crash"))
        assert died.value.status == 503
        assert (await built.transcribe(audio(tmp_path, "hi"))).startswith("hi from ")
        await built.close()

    asyncio.run(go())


def test_the_workers_errors_come_back_as_themselves(tmp_path: Path) -> None:
    async def go() -> None:
        built = await engine(tmp_path)
        with pytest.raises(NotAudio):
            await built.transcribe(audio(tmp_path, "silence"))
        await built.close()

    asyncio.run(go())


def test_close_kills_work_in_progress(tmp_path: Path) -> None:
    async def go() -> None:
        built = await engine(tmp_path)
        worker = int((tmp_path / "loaded").read_text())
        job = asyncio.create_task(built.transcribe(audio(tmp_path, "slow")))
        await asyncio.sleep(0.2)
        await built.close()
        for _ in range(50):
            if not alive(worker):
                break
            await asyncio.sleep(0.05)
        assert not alive(worker)
        job.cancel()

    asyncio.run(go())
