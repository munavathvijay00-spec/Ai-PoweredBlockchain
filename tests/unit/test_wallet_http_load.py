"""Loopback HTTP benchmark for the real copilot route and PostgreSQL query.

Uses only the disposable CI database and per-connection temporary tables.
Authentication and third-party providers are outside this benchmark.
"""
import asyncio
import math
import os
import socket
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import urlsplit

import asyncpg
from fastapi import FastAPI
import httpx
import pytest
import uvicorn

from src.api import investigator_routes as api

DSN = os.getenv("DATABASE_URL", "")
DB = urlsplit(DSN)
WALLETS = [f"0x{1000+i:040x}" for i in range(16)]


async def seed(conn):
    await conn.execute("""
        CREATE TEMP TABLE wallet_transfer_evidence AS
        SELECT 1 AS chain_id, wallet AS wallet_address, wallet AS from_address,
               '0x'||lpad(to_hex(1+i%9),40,'0') AS to_address,
               i::text AS evidence_key, i::text AS provider_unique_id,
               '0x'||lpad(to_hex(w*1000+i),64,'0') AS tx_hash,
               'external'::text AS category, 'out'::text AS direction,
               'ETH'::text AS asset, '1'::text AS value_text,
               NULL::text AS token_id, NULL::text AS contract_address,
               i+i/(w+2) AS block_number, NULL::timestamptz AS block_timestamp,
               NULL::text AS evidence_url
        FROM unnest($1::text[]) WITH ORDINALITY AS wallets(wallet,w)
        CROSS JOIN generate_series(1,120) AS series(i)
    """, WALLETS)


async def exercise(client, wallet):
    start = perf_counter()
    response = await client.post(f"/api/wallets/{wallet}/copilot?limit=150")
    response.raise_for_status()
    report = response.json()
    assert report["address"] == wallet
    assert report["quality"]["accepted"] == 120
    assert report["behavior"]["status"] == "scored"
    hashes = report["claims"][0]["citations"][0]["transaction_hashes"]
    assert hashes and all(int(h, 16)//1000 == WALLETS.index(wallet)+1 for h in hashes)
    return (perf_counter()-start)*1000


@pytest.mark.skipif(DB.hostname not in {"localhost", "127.0.0.1"} or
                    DB.path != "/blockchain_analytics_test", reason="Local test database required")
@pytest.mark.asyncio
async def test_wallet_http_postgres(capsys, monkeypatch):
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.require_viewer] = lambda: None
    monkeypatch.setattr(api, "_model_slots", asyncio.Semaphore(1))
    monkeypatch.setattr(api, "indexed_sample", AsyncMock(side_effect=AssertionError("external fetch")))
    async with asyncpg.create_pool(DSN, min_size=4, max_size=4, init=seed) as pool:
        repo = SimpleNamespace(db=pool)
        app.dependency_overrides[api.get_transaction_repo] = lambda: repo
        server = uvicorn.Server(uvicorn.Config(app, loop="asyncio", lifespan="off", log_level="error"))
        server.install_signal_handlers = lambda: None
        with socket.socket() as sock, patch("src.agents.wallet_investigator.get_explainer", return_value=None):
            sock.bind(("127.0.0.1", 0))
            base = f"http://127.0.0.1:{sock.getsockname()[1]}"
            task = asyncio.create_task(server.serve(sockets=[sock]))
            try:
                async with asyncio.timeout(10):
                    while not server.started:
                        if task.done():
                            await task
                            pytest.fail("Server exited before startup")
                        await asyncio.sleep(.01)
                async with httpx.AsyncClient(base_url=base, timeout=30, trust_env=False) as client:
                    for mode, batch in [("distinct", WALLETS), ("repeated", WALLETS[:4]*4)]:
                        samples = []
                        for _ in range(4):
                            samples.extend(await asyncio.gather(*(exercise(client,w) for w in batch)))
                        samples.sort()
                        with capsys.disabled():
                            print(f"\nWallet HTTP {mode}: {len(samples)} OK, concurrency=16, "
                                  f"p50={samples[31]:.1f}ms p95={samples[math.ceil(.95*len(samples))-1]:.1f}ms "
                                  f"max={samples[-1]:.1f}ms")
                api.indexed_sample.assert_not_awaited()
            finally:
                server.should_exit = True
                await task
