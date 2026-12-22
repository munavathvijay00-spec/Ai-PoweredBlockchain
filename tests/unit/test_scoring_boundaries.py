from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest

from src.ml.anomaly import MIN_SAMPLE_SIZE, transaction_anomaly
from src.risk.history_context import load_recent_activity
from src.risk.scorer import RiskScorer


END = datetime(2025, 1, 1, tzinfo=timezone.utc)


@pytest.mark.asyncio
@pytest.mark.parametrize("eth,points", [(1, 10), (10, 20), (100, 30), (1000, 40)])
async def test_exact_wei_boundaries(eth, points):
    scorer = RiskScorer()
    threshold = eth * 10**18
    below = await scorer.score_transaction({"value": threshold - 1}, [])
    at = await scorer.score_transaction({"value": threshold}, [])
    assert below["score"] == points - 10
    assert at["score"] == points


@pytest.mark.asyncio
async def test_history_window_uses_unique_prior_transfers():
    history = [
        {"hash": key, "timestamp": END + timedelta(minutes=minutes),
         "value": 1, "direction": "outgoing"}
        for key, minutes in [("a", -60), ("A", -60), ("b", -61), ("c", 1), ("d", 0)]
    ]
    result = await RiskScorer(bursty_threshold=1).score_transaction(
        {"hash": "D", "timestamp": END, "value": 6}, history,
    )
    assert [factor["factor"] for factor in result["factors"]] == ["unusual_value"]
    assert result["factors"][0]["comparison_count"] == 1
    assert result["factors"][0]["comparison_total_wei"] == "1"


@pytest.mark.asyncio
async def test_self_transfer_counts_once_without_a_counterparty():
    db = AsyncMock()
    db.fetch.return_value = [{"hash": "a", "timestamp": END, "block_number": 1,
                              "from_address": "A", "to_address": "a", "value": 1}]
    rows = (await load_recent_activity(db, ["a"], 2))["a"]
    assert len(rows) == 1
    assert rows[0]["direction"] == "self"
    assert rows[0]["counterparty"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("tied", [True, False])
async def test_ping_pong_requires_observable_order(tied):
    history = [{"counterparty": "a", "direction": direction,
                "timestamp": END - timedelta(minutes=0 if tied else i)}
               for i, direction in enumerate(["incoming", "outgoing"] * 2)]
    history[0]["timestamp"] = END.replace(tzinfo=None)
    result = await RiskScorer().score_transaction({"timestamp": END}, history)
    assert any(f["factor"] == "ping_pong_pattern" for f in result["factors"]) == (not tied)


@pytest.mark.asyncio
@pytest.mark.parametrize("outlier", [False, True])
async def test_isolation_forest_ranks_ties_and_outliers(outlier):
    db = AsyncMock()
    rows = [{"hash": str(i), "timestamp": END, "value": 1} for i in range(MIN_SAMPLE_SIZE)]
    if outlier:
        rows[0]["value"] = 10**25
    db.fetch.return_value = rows
    result = await transaction_anomaly(db, "0")
    if outlier:
        assert result["anomaly_band"] == "high"
        assert result["equal_score_count"] == 1
    else:
        assert result["anomaly_percentile"] == 0.5
        assert result["equal_score_count"] == len(rows)
        assert result["anomaly_band"] == "typical"
