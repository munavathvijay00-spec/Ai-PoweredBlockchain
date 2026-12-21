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
