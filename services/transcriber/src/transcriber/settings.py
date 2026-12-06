"""Every setting of the service, read once from TRANSCRIBER_* and checked before anything starts."""

from typing import Literal

from pydantic import Field, PositiveFloat, PositiveInt, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

LogLevel = Literal["TRACE", "DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="TRANSCRIBER_", extra="forbid", frozen=True)

    host: str = "0.0.0.0"  # noqa: S104 - a container listens on every interface
    port: int = Field(default=8000, ge=1, le=65_535)

    # tiny, base, small, medium, large-v3, turbo: bigger is better and slower. small runs at a
    # few times real speed on a laptop CPU.
    model: str = "small"
    device: Literal["cpu", "cuda", "auto"] = "cpu"
    # int8 on a CPU: about half the memory and twice the speed of float32, at a small loss.
    compute_type: str = "int8"
    # Threads one transcription uses; 0 lets CTranslate2 pick (every core).
    cpu_threads: int = Field(default=0, ge=0)
    # Transcriptions at once, each in its own process with its own copy of the model. Each
    # already uses every core it is given, so more mostly add memory.
    concurrency: PositiveInt = 1

    # Unset: no key needed (the service listens on a private network only).
    api_key: SecretStr | None = None
    max_upload_bytes: PositiveInt = 25 * 1024 * 1024
    # One request in all, waiting for a free process included; past it the work is killed.
    timeout_s: PositiveFloat = 900.0

    # On SIGTERM: requests in flight get this long, then are cut off (their work killed), and
    # closing what is left gets shutdown_timeout_s more. Keep the sum under the platform's kill.
    graceful_shutdown_s: PositiveFloat = 20.0
    shutdown_timeout_s: PositiveFloat = 5.0

    log_level: LogLevel = "INFO"
    # JSON lines for a log pipeline; off for reading in a terminal.
    log_json: bool = True
