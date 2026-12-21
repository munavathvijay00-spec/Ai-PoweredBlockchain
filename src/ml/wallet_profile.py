"""Bounded, wallet-relative behavioral profiling. No fraud labels or risk-score inputs."""
from __future__ import annotations

from collections import Counter, defaultdict
from functools import lru_cache
from math import log1p
import re
from statistics import median

from src.forensics.wallet_analysis import _address, _timestamp, canonical_asset_key

MIN_BLOCKS = 62
FEATURES = ("Transfers", "Distinct peers", "Outgoing share", "New peer share",
            "Blocks since activity", "Asset count", "Largest peer share")


def indexed_rows(transfers):
    rows = []
    for t in transfers:
        if not hasattr(t, "get"):
            rows.append({"block_number": None})
            continue
        try:
            block = int(t.get("block_number_hex"), 16)
        except (ValueError, TypeError):
            block = None
        if block is None:
            try:
                block = int(str(t.get("block_number")))
            except (ValueError, TypeError):
                block = None
        meta, contract = t.get("metadata"), t.get("raw_contract")
        rows.append(dict(t, tx_hash=t.get("hash") or t.get("tx_hash"), provider_unique_id=t.get("unique_id") or t.get("provider_unique_id"),
                         evidence_key=t.get("unique_id") or t.get("evidence_key"),
                         block_number=block, value_text=str(t.get("value") or 0) if t.get("value") is not None else t.get("value_text"),
                         block_timestamp=(meta.get("blockTimestamp") if isinstance(meta, dict) else None) or t.get("block_timestamp"),
                         contract_address=(contract.get("address") if isinstance(contract, dict) else None) or t.get("contract_address")))
    return sorted(rows, key=lambda row: row["block_number"] or 0, reverse=True)


def prepare(wallet, rows):
    """Prefer one copy per provider event while preserving separate logs in one tx."""
    seen, accepted = set(), []
    invalid = duplicates = missing_time = missing_block = self_count = unresolved = 0
    for raw in rows:
        if not hasattr(raw, "keys"):
            invalid += 1
            continue
        r = dict(raw)
        src, dst = _address(r.get("from_address")), _address(r.get("to_address"))
        tx = str(r.get("tx_hash") or "").lower()
        if not src or not dst or wallet not in (src, dst) or not re.fullmatch("0x[a-f0-9]{64}", tx):
            invalid += 1
            continue
        token = _address(r.get("contract_address"))
        event = r.get("provider_unique_id") or r.get("evidence_key")
        if any(isinstance(value, (list, dict, set)) for value in (event, r.get("token_id"), r.get("category"))):
            invalid += 1
            continue
        key = (tx, event, src, dst, token, r.get("token_id"), r.get("category"))
        if event and key in seen:
            duplicates += 1
            continue
        seen.add(key)
        if src == dst:
            self_count += 1
            continue
        stamp = _timestamp(r.get("block_timestamp"))
        try:
            block = int(str(r.get("block_number")))
            if not 0 < block < 2**64:
                block = None
        except (ValueError, TypeError):
            block = None
        missing_time += int(stamp is None)
        missing_block += int(block is None)
        r.update(from_address=src, to_address=dst, tx_hash=tx, block_timestamp=stamp,
                 block_number=block, contract_address=token, evidence_url="https://etherscan.io/tx/"+tx,
                 direction="out" if src == wallet else "in")
        unresolved += int("unverified-symbol:" in canonical_asset_key(r))
        accepted.append(r)
    quality = dict(scanned=len(rows), accepted=len(accepted), invalid=invalid, duplicates=duplicates,
                   missing_time=missing_time, missing_block=missing_block, self_transfers=self_count,
                   unverified_assets=unresolved)
    return accepted, quality


def observations(wallet, rows):
    blocks = defaultdict(list)
    for row in rows:
        if row.get("block_number"):
            blocks[row["block_number"]].append(row)
    history, previous = set(), None
    for number, group in sorted(blocks.items()):
        peers = Counter(r["to_address"] if r["from_address"] == wallet else r["from_address"] for r in group)
        assets = {canonical_asset_key(r) for r in group}
        values = (len(group), len(peers), sum(r["from_address"] == wallet for r in group)/len(group),
                  len(peers.keys()-history)/len(peers), number-previous if previous else 0,
                  sum("unverified-symbol:" not in a for a in assets), max(peers.values())/len(group))
        if previous is not None:
            yield number, values, sorted({r["tx_hash"] for r in group})[:5]
        history.update(peers)
        previous = number


def _training_count(size):
    return size - 1 - min(100, max(20, (size - 1) // 3))


# Match the 32-entry indexed sample cache. Keys contain only numeric block
# vectors (at most 601 per entry), never wallet identifiers or raw evidence.
@lru_cache(maxsize=32)
def _rank(vectors):
    import numpy as np
    from sklearn.ensemble import IsolationForest
    # Train on an earlier window, calibrate on later blocks, score the newest only.
    matrix = np.array([[log1p(x) if i in (0,1,4,5) else x for i,x in enumerate(v)] for v in vectors])
    cut = _training_count(len(matrix))
    model = IsolationForest(n_estimators=80, max_samples=min(256,cut), random_state=42, n_jobs=1)
    model.fit(matrix[:cut])
    scores = -model.score_samples(matrix[cut:])
    # Tree paths saturate beyond the training extrema. Preserve the magnitude
    # of unusually large counts and gaps on the same log scale as the model.
    # Fit bounds on training only, then rank the combined score against later
    # calibration blocks. A missing stretch of history can also create a gap.
    columns = [0, 1, 4, 5]
    train = matrix[:cut, columns]
    upper = train.max(axis=0)
    span = np.maximum(upper - train.min(axis=0), log1p(1))
    excess = np.maximum(0, (matrix[cut:, columns] - upper) / span)
    combined = scores + np.log1p(excess.max(axis=1))
    calibration, target = combined[:-1], combined[-1]
    # Strict comparison means a constant sample never reports a top anomaly.
    percentile = round(100*float(np.mean(calibration < target)), 1)
    differences = []
    for i, name in enumerate(FEATURES):
        base = [v[i] for v in vectors[:cut]]
        observed, typical = vectors[-1][i], median(base)
        if observed == typical:
            continue
        rank = sum(x < observed if observed > typical else x > observed for x in base)/cut
        differences.append(dict(feature=name, observed=round(observed, 3), typical=round(typical, 3),
                                contrast=round(rank*100, 1)))
    return dict(percentile=percentile,
                comparison_at_or_above=int(np.sum(calibration >= target)),
                comparison_ties=int(np.sum(calibration == target)),
                forest_percentile=round(100*float(np.mean(scores[:-1] < scores[-1])), 1),
                above_training_range=[FEATURES[col] for col, value in zip(columns, excess[-1]) if value > 0],
                training=cut, calibration=len(calibration),
                differences=sorted(differences, key=lambda d: -d["contrast"])[:3])


def profile(wallet, rows):
    observations_list = list(observations(wallet, rows))
    n = len({r["block_number"] for r in rows if r.get("block_number")})
    result = dict(model="Isolation Forest + range check", version="wallet-block-v2", active_blocks=n,
                  minimum_blocks=MIN_BLOCKS, status="insufficient_history",
                  interpretation="Relative to this wallet's sampled active blocks. Not a fraud probability.")
    if n < MIN_BLOCKS:
        return result
    vectors = tuple(o[1] for o in observations_list[-601:])
    block, _, hashes = observations_list[-1]
    if len(set(vectors[:_training_count(len(vectors))])) < 2:
        return dict(result, status="constant_history")
    return dict(result, **_rank(vectors), status="scored", block=block, hashes=hashes)

