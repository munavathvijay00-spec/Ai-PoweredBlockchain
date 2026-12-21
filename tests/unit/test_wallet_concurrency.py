"""Reproducible handler load check with isolated evidence and no provider calls."""
import asyncio
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from src.api import investigator_routes as api


@pytest.mark.asyncio
async def test_concurrent_wallet_reports(capsys):
    async def fetch(query, wallet, limit):
        await asyncio.sleep(.005)
        return [dict(from_address=wallet, to_address=f"0x{i%8+1:040x}",
                     tx_hash=f"0x{i:064x}", evidence_key=str(i),
                     category="external", block_number=i+i//4)
                for i in range(120, 0, -1)]

    db = SimpleNamespace(fetch=AsyncMock(side_effect=fetch))
    repo = SimpleNamespace(db=db)
    wallets = ["0x"+digit*40 for digit in "abcd"]

    async def request(wallet):
        start = perf_counter()
        result = await api.investigation_copilot(wallet, 150, 30, None, repo)
        assert result["address"] == wallet
        assert result["quality"]["accepted"] == 120
        assert result["behavior"]["status"] == "scored"
        assert result["claims"][0]["citations"][0]["transaction_hashes"]
        return (perf_counter()-start)*1000

    with patch("src.agents.wallet_investigator.get_explainer", return_value=None):
        start = perf_counter()
        times = sorted(await asyncio.gather(*(request(w) for w in wallets*16)))
        elapsed = perf_counter()-start
        assert db.fetch.await_count == 4
        with capsys.disabled():
            print(f"\nWallet handlers: 64 completed, 4 reads, p95={times[60]:.1f}ms, elapsed={elapsed:.2f}s")
        await request(wallets[0])
        assert db.fetch.await_count == 5


@pytest.mark.asyncio
async def test_cancelled_waiter_and_failed_leader_do_not_poison_retry():
    wallet = "0x"+"a"*40
    repo = SimpleNamespace(db=object())
    gate = asyncio.Event()

    async def work(*args):
        await gate.wait()
        raise TimeoutError()

    with patch.object(api, "_run_investigation", side_effect=work) as run:
        a, b = [asyncio.create_task(api._investigate(wallet, 150, 30, repo)) for _ in range(2)]
        await asyncio.sleep(0)
        a.cancel()
        with pytest.raises(asyncio.CancelledError):
            await a
        gate.set()
        with pytest.raises(TimeoutError):
            await b
        assert run.await_count == 1
        with pytest.raises(TimeoutError):
            await api._investigate(wallet, 150, 30, repo)
        assert run.await_count == 2
