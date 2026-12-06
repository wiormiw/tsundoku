"""What routes take, as `Annotated` aliases. The objects are built once in the lifespan (the
composition root) and kept on `app.state`; a test passes its own to `create_app`."""

import hmac
from typing import Annotated

from fastapi import Depends, Header, Request

from transcriber.engine import Engine
from transcriber.lifecycle import Lifecycle
from transcriber.problems import ProblemError
from transcriber.settings import Settings


def _settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def _engine(request: Request) -> Engine:
    engine: Engine = request.app.state.engine
    return engine


def _lifecycle(request: Request) -> Lifecycle:
    lifecycle: Lifecycle = request.app.state.lifecycle
    return lifecycle


SettingsDep = Annotated[Settings, Depends(_settings)]
EngineDep = Annotated[Engine, Depends(_engine)]
LifecycleDep = Annotated[Lifecycle, Depends(_lifecycle)]


def authorized(
    settings: SettingsDep, authorization: Annotated[str | None, Header()] = None
) -> None:
    if settings.api_key is None:
        return
    given = (authorization or "").removeprefix("Bearer ")
    # Constant time: the comparison must not tell how much of a guess was right.
    if not hmac.compare_digest(given.encode(), settings.api_key.get_secret_value().encode()):
        raise ProblemError(401, "auth.key.invalid", "Unauthorized", "A bearer key is needed.")
