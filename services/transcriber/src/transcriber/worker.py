"""What runs inside a worker process: the model, loaded once by `load`, and the work. Module-level,
since a process pool sends functions by name (forkserver re-imports this module in the child)."""

import os
from typing import Any

_model: Any = None


class NotAudio(ValueError):
    """The upload has no sound in it: the caller's mistake."""


def load(model: str, device: str, compute_type: str, cpu_threads: int) -> None:
    global _model
    from faster_whisper import WhisperModel

    _model = WhisperModel(model, device=device, compute_type=compute_type, cpu_threads=cpu_threads)


def pid() -> int:
    """Answers once the model is loaded: the initializer runs before any task."""
    return os.getpid()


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
    segments, _info = _model.transcribe(path, vad_filter=True)
    return " ".join(segment.text.strip() for segment in segments).strip()
