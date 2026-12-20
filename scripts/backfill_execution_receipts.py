"""Verify legacy retained transactions against canonical execution receipts.

Run with python -m scripts.backfill_execution_receipts for a dry run.
Use --apply to update status and gas_used. Each run scans at most --limit
rows after --after-id. Resume with the printed cursor. Scores are unchanged.
"""
import argparse
import asyncio

from src.blockchain.client import BlockchainClient
from src.blockchain.normalizer import TransactionNormalizer
from src.database.connection import get_db


async def backfill(limit: int, after_id: int, apply: bool) -> None:
    db = await get_db()
    client = BlockchainClient()
    checked = updated = skipped = 0
    cursor = after_id
    canonical_blocks = {}
    hex_text = TransactionNormalizer._to_hex_string
    try:
        if not await client.connect():
            raise RuntimeError("Unable to connect to Ethereum mainnet")
        rows = await db.fetch(
            """SELECT id, hash, block_number FROM transactions
               WHERE status = 'confirmed' AND id > $1
               ORDER BY id LIMIT $2""",
            after_id, limit,
        )
        for row in rows:
            cursor = row["id"]
            checked += 1
            try:
                receipt = await client.get_receipt(row["hash"])
                height = int(row["block_number"])
                if height not in canonical_blocks:
                    block = await client.get_block(height)
                    canonical_blocks[height] = (
                        hex_text(block["hash"]).lower(),
                        {hex_text(tx).lower() for tx in block["transactions"]},
                    )
                block_hash, members = canonical_blocks[height]
                if (
                    hex_text(receipt["transactionHash"]).lower() != row["hash"].lower()
                    or hex_text(receipt["blockHash"]).lower() != block_hash
                    or int(receipt["blockNumber"]) != height
                    or row["hash"].lower() not in members
                    or receipt.get("status") not in (0, 1)
                ):
                    skipped += 1
                    continue
                status = "succeeded" if receipt["status"] == 1 else "failed"
                gas_used = int(receipt["gasUsed"])
                if apply:
                    result = await db.execute(
                        """UPDATE transactions SET status = $1, gas_used = $2
                           WHERE id = $3 AND hash = $4 AND block_number = $5
                             AND status = 'confirmed'""",
                        status, gas_used, row["id"], row["hash"], height,
                    )
                    if result == "UPDATE 1":
                        updated += 1
                else:
                    updated += 1
            except Exception as exc:
                skipped += 1
                print(f"Skipped record {cursor}: {type(exc).__name__}")
        print(f"Checked {checked}, {'updated' if apply else 'eligible'} {updated}, "
              f"skipped {skipped}, next --after-id {cursor}")
    finally:
        await client.close()
        await db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=100)
    parser.add_argument("--after-id", type=int, default=0)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.limit <= 1000 or args.after_id < 0:
        parser.error("limit must be 1–1000 and after-id must be nonnegative")
    asyncio.run(backfill(args.limit, args.after_id, args.apply))


if __name__ == "__main__":
    main()
