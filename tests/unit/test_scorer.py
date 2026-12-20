"""Unit tests for the risk scorer."""
import pytest

from src.risk.scorer import RiskScorer


@pytest.mark.unit
class TestRiskScorer:
    """Test risk scoring heuristics."""

    def setup_method(self):
        """Create a fresh scorer for each test."""
        self.scorer = RiskScorer(
            large_tx_threshold_eth=10.0,
            bursty_window_minutes=60,
            bursty_threshold=10,
            new_wallet_days=30,
        )

    async def test_blacklisted_address_returns_100(self, sample_tx):
        """Any blacklisted interaction = instant 100."""
        result = await self.scorer.score_transaction(
            tx=sample_tx,
            address_history=[],
            is_blacklisted=True,
        )
        assert result['score'] == 100
        assert any('blacklist' in f['factor'] for f in result['factors'])

    @pytest.mark.parametrize("eth, tier", [
        (1, "medium_transaction"), (10, "notable_transaction"),
        (100, "large_transaction"), (1000, "whale_transaction"),
    ])
    async def test_size_alone_stays_below_review(self, eth, tier):
        result = await self.scorer.score_transaction({"value": eth * 10**18}, [])
        assert result["score"] == 10
        assert result["factors"][0]["factor"] == tier
        assert result["factors"][0]["points"] == 10

    async def test_history_is_relative_to_transaction_time(self):
        from datetime import datetime, timedelta, timezone
        when = datetime(2020, 1, 1, tzinfo=timezone.utc)
        tx = {"value": 10**19, "timestamp": when}
        for minutes, expected in [(-120, 10), (1, 10), (-1, 45)]:
            history = [{"timestamp": when + timedelta(minutes=minutes), "value": 1}] * 20
            result = await self.scorer.score_transaction(tx, history)
            assert result["score"] == expected

    async def test_zero_value_is_context_not_risk(self, sample_tx):
        """Zero native ETH alone is not evidence of risky behavior."""
        sample_tx['value'] = 0
        result = await self.scorer.score_transaction(
            tx=sample_tx,
            address_history=[],
            is_blacklisted=False,
        )
        assert result['score'] == 0
        assert any(f['factor'] == 'zero_value' and f['points'] == 0 for f in result['factors'])

    async def test_clean_transaction_low_score(self, sample_tx):
        """A small, normal transaction should have a low score."""
        sample_tx['value'] = 1 * 10**18  # 1 ETH
        result = await self.scorer.score_transaction(
            tx=sample_tx,
            address_history=[],
            is_blacklisted=False,
        )
        assert result['score'] < 15  # should be low

    async def test_score_capped_at_100(self, sample_tx):
        """Score must never exceed 100."""
        sample_tx['value'] = 10**21  # 1000 ETH
        # Add fake history to trigger more factors
        history = [
            {'to_address': '0x' + 'x' * 40, 'value': 100, 'timestamp': None}
            for _ in range(20)
        ]
        result = await self.scorer.score_transaction(
            tx=sample_tx,
            address_history=history,
            is_blacklisted=True,
        )
        assert result['score'] == 100
        assert result['score'] <= 100

    async def test_returns_factors_list(self, sample_tx):
        """Result should include a factors list."""
        result = await self.scorer.score_transaction(
            tx=sample_tx,
            address_history=[],
            is_blacklisted=False,
        )
        assert 'score' in result
        assert 'factors' in result
        assert isinstance(result['factors'], list)

    def test_detect_bursty_with_history(self):
        """Should detect bursty activity with many recent txs."""
        from datetime import datetime
        now = datetime.now()
        history = [
            {'to_address': '0x' + 'x' * 40, 'value': 100, 'timestamp': now}
            for _ in range(15)
        ]
        assert self.scorer._detect_bursty(history) is True

    def test_detect_bursty_with_empty_history(self):
        """Empty history = no bursty."""
        assert self.scorer._detect_bursty([]) is False

    def test_detect_ping_pong_pattern(self):
        """Detects back-and-forth between same addresses."""
        history = [
            {'to_address': '0x' + 'a' * 40},
            {'to_address': '0x' + 'b' * 40},
            {'to_address': '0x' + 'a' * 40},
            {'to_address': '0x' + 'b' * 40},
            {'to_address': '0x' + 'a' * 40},
            {'to_address': '0x' + 'b' * 40},
        ]
        assert self.scorer._detect_ping_pong(history) is True

    def test_no_ping_pong_pattern(self):
        """Diverse addresses = no ping-pong."""
        history = [
            {'to_address': f'0x{i:040x}'}
            for i in range(10)
        ]
        assert self.scorer._detect_ping_pong(history) is False