"""Stand-ins for the worker, run in real child processes (so module-level, and importable there)."""

import os
import time
from pathlib import Path

from transcriber.worker import NotAudio


def load(marker: str) -> None:
    Path(marker).write_text(str(os.getpid()))


def pid() -> int:
    return os.getpid()


def work(path: str) -> str:
    text = Path(path).read_text()
    if text == "slow":
        time.sleep(60)
    if text == "crash":
        os._exit(1)
    if text == "silence":
        raise NotAudio(path)
    return f"{text} from {os.getpid()}"
