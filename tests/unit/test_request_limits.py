import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from starlette.requests import Request
from starlette.responses import Response

from src.api import security


@pytest.fixture
def middleware(monkeypatch):
    settings = SimpleNamespace(max_request_body_bytes=5, expensive_max_concurrency=1,
                               public_rate_limit_per_minute=2)
    monkeypatch.setattr(security, "get_settings", lambda: settings)
    monkeypatch.delenv("REDIS_URL", raising=False)

    async def echo(scope, receive, send):
        data = await Request(scope, receive).body()
        await Response(data)(scope, receive, send)

    return security.AbuseProtectionMiddleware(echo)


@pytest.mark.parametrize("length,chunks,status", [
    (None, [b"ab", b"cde"], 200),
    (b"5", [b"abcde"], 200),
    (None, [b"abc", b"def"], 413),
    (b"2", [b"abc", b"def"], 413),
    (b"6", [], 413),
    (b"-1", [], 400),
    (b"abc", [], 400),
    (b"4", [b"ab"], 400),
])
@pytest.mark.asyncio
async def test_body_limit_and_replay(middleware, length, chunks, status):
    headers = [] if length is None else [(b"content-length", length)]
    scope = {"type": "http", "method": "POST", "path": "/", "headers": headers}
    pending = list(chunks)
    messages = []

    async def receive():
        if not pending:
            await asyncio.Event().wait()
        return {"type": "http.request", "body": pending.pop(0), "more_body": bool(pending)}

    async def send(message):
        messages.append(message)

    await asyncio.wait_for(middleware(scope, receive, send), 2)
    assert messages[0]["status"] == status
    assert b"x-request-id" in dict(messages[0]["headers"])
    if status == 200:
        assert b"".join(m.get("body", b"") for m in messages) == b"abcde"


def test_local_capacity_and_expiry(middleware, monkeypatch):
    monkeypatch.setattr(security, "_MAX_LOCAL_BUCKETS", 2)
    allow = middleware._local_allowed
    assert allow("a", "public", 0)[0]
    assert allow("b", "public", 1)[0]
    assert allow("a", "public", 2)[0]
    assert not allow("c", "public", 3)[0]
    assert not allow("a", "public", 4)[0]
    assert allow("c", "public", 61)[0]
    assert ("b", "public") not in middleware._buckets


@pytest.mark.asyncio
async def test_redis_timeout_fallback_and_recovery(middleware, monkeypatch):
    monkeypatch.setattr(security, "_REDIS_TIMEOUT", 0.01)
    middleware._redis = MagicMock()
    pipe = middleware._redis.pipeline.return_value
    pipe.__aenter__.return_value = pipe

    async def stall():
        await asyncio.sleep(5)

    pipe.execute = AsyncMock(side_effect=stall)

    async def run():
        for expected in (True, True, False):
            allowed, _, source = await middleware._allowed("a", "public")
            assert (allowed, source) == (expected, "local_fallback")
        assert pipe.execute.await_count == 1
        middleware._redis_retry_at = 0
        pipe.execute = AsyncMock(return_value=(3, True))
        allowed, _, source = await middleware._allowed("a", "public")
        assert (allowed, source) == (False, "redis")
        assert pipe.expire.call_args.args == (pipe.incr.call_args.args[0], 70)

    await asyncio.wait_for(run(), 2)
