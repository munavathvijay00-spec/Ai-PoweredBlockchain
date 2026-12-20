from unittest.mock import AsyncMock, MagicMock

import pytest

from src.ingest.reorg import _verified_common_ancestor, recover_shallow_reorg, transaction_hashes


def tx_hash(char):
    return "0x" + char * 64


def block(height, hash_char, tx_chars):
    return {
        "number": height,
        "hash": tx_hash(hash_char),
        "parentHash": tx_hash("f"),
        "transactions": [{"hash": tx_hash(char)} for char in tx_chars],
    }


class FakeClient:
    def __init__(self, blocks):
        self.blocks = blocks

    async def get_block(self, height, full_transactions=False):
        return self.blocks[height]


class FakeDb:
    def __init__(self, stored, lineage=None):
        self.stored = stored
        self.lineage = lineage or {}

    async def fetchrow(self, query, height):
        value = self.lineage.get(height)
        if value is None:
            return None
        return {"block_hash": value[0], "transaction_count": value[1]}

    async def fetch(self, query, height):
        return [{"hash": value.lower()} for value in self.stored.get(height, [])]


def test_transaction_hashes_reject_duplicate_membership():
    with pytest.raises(ValueError, match="duplicate"):
        transaction_hashes(block(10, "a", ["1", "1"]))


@pytest.mark.asyncio
async def test_bootstrap_finds_exact_transaction_membership_ancestor():
    blocks = {
        99: block(99, "9", ["1", "2"]),
        98: block(98, "8", ["3", "4"]),
    }
    blocks[99]["parentHash"] = tx_hash("8")
    db = FakeDb({99: [tx_hash("x")], 98: [tx_hash("3"), tx_hash("4")]})
    result = await _verified_common_ancestor(db, FakeClient(blocks), 100, 2, tx_hash("9"))
    assert result == (blocks[98], tx_hash("8"), "exact_transaction_membership")


@pytest.mark.asyncio
async def test_lineage_hash_is_preferred_as_ancestor_proof():
    blocks = {99: block(99, "9", ["1"])}
    db = FakeDb({}, lineage={99: (tx_hash("9"), 1)})
    result = await _verified_common_ancestor(db, FakeClient(blocks), 100, 1, tx_hash("9"))
    assert result == (blocks[99], tx_hash("9"), "lineage_hash")


@pytest.mark.asyncio
async def test_empty_block_membership_does_not_bootstrap_ancestor():
    blocks = {99: block(99, "9", [])}
    result = await _verified_common_ancestor(FakeDb({99: []}), FakeClient(blocks), 100, 1, tx_hash("9"))
    assert result is None


def recovery_inputs():
    tip = block(100, "a", [])
    tip["parentHash"] = tx_hash("9")
    ancestor = block(99, "9", ["1"])
    db = MagicMock()
    db.execute = AsyncMock(return_value="DELETE 1")
    db.fetchval = AsyncMock(return_value=False)
    db.fetchrow = AsyncMock(return_value={
        "block_hash": tx_hash("9"), "transaction_count": 1,
        "parent_hash": tx_hash("f"), "last_block": 99,
    })
    return db, [tip, ancestor, tip.copy()]


async def recover(db, responses):
    client = MagicMock()
    client.get_block = AsyncMock(side_effect=responses)
    return await recover_shallow_reorg(
        db, client, checkpoint_block=100, checkpoint_hash=tx_hash("b"),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("index, field, value, reason", [
    (0, "hash", tx_hash("b"), "no longer reproducible"),
    (1, "number", 98, "wrong block height"),
    (1, "hash", tx_hash("8"), "discontinuous"),
    (1, "transactions", None, "missing canonical"),
    (1, "transactions", [], "inconsistent transaction count"),
    (2, "hash", tx_hash("c"), "fork changed"),
])
async def test_unstable_fork_never_starts_rewind(index, field, value, reason):
    db, responses = recovery_inputs()
    responses[index][field] = value
    with pytest.raises(RuntimeError, match=reason):
        await recover(db, responses)
    db.transaction.assert_not_called()
    assert all("DELETE" not in call.args[0] for call in db.execute.await_args_list)


@pytest.mark.asyncio
async def test_verified_ancestor_is_persisted_without_refetch():
    db, responses = recovery_inputs()
    result = await recover(db, responses)
    assert result.ancestor_hash == tx_hash("9")
    assert result.deleted_transactions == 1
    assert db.execute.await_args.args[1:] == (99, tx_hash("9"), tx_hash("f"), 1)
    db.transaction.return_value.__aexit__.assert_awaited_once_with(None, None, None)


def test_rejects_non_hex_membership():
    with pytest.raises(ValueError, match="invalid transaction hash"):
        transaction_hashes(block(99, "9", ["z"]))
