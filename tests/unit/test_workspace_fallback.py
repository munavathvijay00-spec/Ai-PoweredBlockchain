from unittest.mock import AsyncMock

import httpx
import pytest
from src.api import main


@pytest.mark.asyncio
async def test_bundled_workspace_survives_database_quota(monkeypatch, tmp_path):
    monkeypatch.setattr(main, "FRONTEND_DIST", tmp_path)
    monkeypatch.setattr(main, "get_db", AsyncMock(side_effect=RuntimeError("PostgreSQL connection failed")))
    monkeypatch.setattr(main.app.state, "data_unavailable", False, raising=False)
    async with main.lifespan(main.app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://localhost") as client:
            assert (await client.get("/workspace-status")).status_code == 503
            assert (await client.get("/api/ml/status")).status_code == 503
            assert (await client.get("/")).json()["status"] == "degraded"


@pytest.mark.asyncio
async def test_workspace_recovery(monkeypatch, tmp_path):
    import asyncio
    from contextlib import asynccontextmanager
    from types import SimpleNamespace

    ready = asyncio.Event()
    stopped = asyncio.Event()
    database = object()
    original_sleep = asyncio.sleep

    @asynccontextmanager
    async def connected(app, db):
        assert db is database
        ready.set()
        try:
            yield
        finally:
            stopped.set()

    monkeypatch.setattr(main, "FRONTEND_DIST", tmp_path)
    monkeypatch.setattr(main, "get_db", AsyncMock(side_effect=[
        RuntimeError("PostgreSQL connection failed"), database]))
    monkeypatch.setattr(main, "_connected", connected)
    monkeypatch.setattr(main, "asyncio", SimpleNamespace(
        sleep=lambda delay: original_sleep(0), Event=asyncio.Event,
        create_task=asyncio.create_task, gather=asyncio.gather))
    monkeypatch.setattr(main.app.state, "data_unavailable", False, raising=False)
    async with main.lifespan(main.app):
        await asyncio.wait_for(ready.wait(), timeout=2)
        assert not main.app.state.data_unavailable
    assert stopped.is_set()
