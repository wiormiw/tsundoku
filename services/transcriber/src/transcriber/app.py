"""The app factory. The lifespan is the composition root: it builds the engine, registers its close,
and says ready only once the model is loaded."""

from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI

from transcriber import problems
from transcriber.engine import Engine, process_engine
from transcriber.lifecycle import Lifecycle
from transcriber.middleware import RequestContext
from transcriber.routes import router
from transcriber.settings import Settings


def create_app(
    settings: Settings | None = None,
    lifecycle: Lifecycle | None = None,
    engine: Callable[[Settings], Engine] = process_engine,
) -> FastAPI:
    settings = settings or Settings()
    lifecycle = lifecycle or Lifecycle(settings.shutdown_timeout_s)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        built = engine(settings)
        app.state.engine = built
        lifecycle.on_shutdown("engine", built.close)
        try:
            await built.start()
            lifecycle.mark_ready()
            yield
        finally:
            await lifecycle.shutdown()

    app = FastAPI(
        title="transcriber",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.settings = settings
    app.state.lifecycle = lifecycle
    app.include_router(router)
    problems.install(app)
    app.add_middleware(RequestContext)
    return app
