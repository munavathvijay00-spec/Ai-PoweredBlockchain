"""Run python -m scripts.benchmark_browser_local with optional pgserver==0.1.4.

Isolated synthetic data, serial ASGI requests, no live services or entity lookups.
"""
import asyncio
import statistics
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import asyncpg
import httpx
import pgserver
from fastapi import FastAPI

from src.api.browse_routes import router
from src.api.dependencies import get_transaction_repo


async def benchmark(uri):
    db = await asyncpg.connect(uri)
    try:
        await db.execute("""
            CREATE TEMP TABLE addresses AS
            SELECT i AS id, '0x'||lpad(to_hex(i),40,'0') AS address
            FROM generate_series(1,1000) i;
            ALTER TABLE addresses ADD PRIMARY KEY (id);
            CREATE TEMP TABLE transactions AS
            SELECT i AS id, '0x'||lpad(to_hex(i),64,'0') AS hash,
                   i%1000+1 AS from_address_id, (i+1)%1000+1 AS to_address_id,
                   i::numeric AS value, i/10 AS block_number,
                   now()-i*interval '1 second' AS timestamp, i%101 AS risk_score,
                   '[]'::jsonb AS risk_factors, NULL::text AS ai_explanation
            FROM generate_series(1,10000) i;
            ALTER TABLE transactions ADD PRIMARY KEY (id);
            ANALYZE transactions;
            ANALYZE addresses;
        """)
        app = FastAPI()
        app.include_router(router)
        addresses = SimpleNamespace(get_entity_matches=AsyncMock(return_value={}))
        repo = SimpleNamespace(db=db, addresses=addresses)
        app.dependency_overrides[get_transaction_repo] = lambda: repo
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://local") as client:
            for clustered, total in [(True, 1000), (False, 10000)]:
                params = {"clustered": clustered, "limit": 25}
                samples = []
                for i in range(33):
                    start = time.perf_counter()
                    response = await client.get("/api/transaction-browser", params=params)
                    elapsed = (time.perf_counter() - start) * 1000
                    response.raise_for_status()
                    data = response.json()
                    assert data["total"] == total and data["matching_transactions"] == 10000
                    assert len(data["transactions"]) == 25
                    if clustered:
                        for item in data["transactions"]:
                            hashes = item["cluster"]["hashes"]
                            assert len(hashes) == item["cluster"]["count"] == 10
                            assert item["hash"] == max(hashes, key=lambda h: int(h, 16) % 101)
                    if i >= 3:
                        samples.append(elapsed)
                print(f"{clustered=} median={statistics.median(samples):.2f}ms "
                      f"p95={sorted(samples)[28]:.2f}ms")
                params["offset"] = total
                end = await client.get("/api/transaction-browser", params=params)
                assert end.json()["total"] == total and not end.json()["transactions"]
    finally:
        await db.close()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory, pgserver.get_server(directory) as server:
        asyncio.run(benchmark(server.get_uri()))
