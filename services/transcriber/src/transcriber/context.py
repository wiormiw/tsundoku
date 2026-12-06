"""Per-request values, carried by the async context (no request scope otherwise)."""

from contextvars import ContextVar

request_id: ContextVar[str] = ContextVar("request_id", default="")
