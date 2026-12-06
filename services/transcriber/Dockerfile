# Speech to text on this machine. The model is fetched on first start into /models (a volume).
FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never HF_HOME=/models
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src src
RUN uv sync --frozen --no-dev && useradd --uid 10001 app && mkdir /models && chown app /models
USER app
EXPOSE 8000
CMD ["/app/.venv/bin/uvicorn", "--factory", "transcriber.app:create_app", "--host", "0.0.0.0", "--port", "8000"]
