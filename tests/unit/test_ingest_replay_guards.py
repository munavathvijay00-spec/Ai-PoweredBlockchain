from datetime import datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from tenacity import wait_none
from web3.exceptions import TransactionNotFound

from src.blockchain import client
from src.database.repositories import TransactionRepository
from src.ingest import reorg

HASH = "0x" + "ab" * 32


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [5, 6])
async def test_racing_insert_rechecks_facts(value):
    db = AsyncMock()
    db.fetch.side_effect = [[], [{"hash": HASH, "block_number": 9, "from_address_id": 1,
                                  "to_address_id": 2, "value": value}]]
    db.execute.return_value = "INSERT 0 0"
    repo = TransactionRepository(db, None)
    tx = {"hash": HASH, "from_address": "a", "to_address": "b", "block_number": 9,
          "value": 5, "timestamp": datetime(2026, 1, 1)}
    operation = repo.bulk_create_transactions([tx], {"a": 1, "b": 2})
    if value == 5:
        assert await operation == 0
    else:
        with pytest.raises(RuntimeError, match="TRANSACTION_PROVENANCE_CONFLICT"):
            await operation


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "changed"])
async def test_unstable_ancestor_never_starts_cleanup(failure):
    db = MagicMock()
    db.execute = AsyncMock()
    db.fetchrow = AsyncMock(return_value={"block_hash": HASH, "transaction_count": 0})
    first = {"number": 9, "hash": HASH, "transactions": []}
    second = TimeoutError() if failure == "timeout" else dict(first, hash="0x" + "cd" * 32)
    rpc = AsyncMock()
    rpc.get_block.side_effect = [first, second]
    with pytest.raises(TimeoutError if failure == "timeout" else RuntimeError):
        await reorg.recover_shallow_reorg(db, rpc, checkpoint_block=10,
                                          checkpoint_hash="0x" + "ef" * 32)
    db.transaction.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", [True, False])
async def test_lookup_retries_transient_errors_only(monkeypatch, missing):
    monkeypatch.setattr(client, "get_settings", lambda: None)
    monkeypatch.setattr(client, "wait_exponential", lambda **kwargs: wait_none())
    rpc = client.BlockchainClient("http://localhost")
    rpc.w3 = MagicMock()
    lookup = AsyncMock(side_effect=[TransactionNotFound("missing")] if missing else
                       [TimeoutError(), ConnectionError(), {"hash": HASH}])
    rpc.w3.eth.get_transaction = lookup
    result = await rpc.get_transaction(HASH)
    assert result == (None if missing else {"hash": HASH})
    assert lookup.await_count == (1 if missing else 3)
