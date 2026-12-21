from unittest.mock import AsyncMock, patch

import pytest

from scripts.validate_wallet_model import evaluate
from src.api import indexed_transfer_routes as routes
from src.forensics.wallet_analysis import analyze_wallet
from src.agents.wallet_investigator import build_wallet_evidence, validate_wallet_payload

WALLET = "0x" + "1"*40
PEER = "0x" + "2"*40


def row(i):
    return dict(from_address=WALLET, to_address=PEER, category="external",
                block_number=i+i//4, tx_hash=f"0x{i:064x}", evidence_key=str(i))


def test_repeated_pair_requires_distinct_hashes_and_a_specific_claim():
    rows = [row(1), row(2), row(3), dict(row(3), evidence_key="log4")]
    contract = build_wallet_evidence(analyze_wallet(WALLET, rows))
    assert contract["findings"][0]["details"]["transaction_count"] == 3
    payload = dict(summary=dict(text="Transfers moved between peers", finding_ids=["F1"]),
                   claims=[], uncertainty="Partial")
    assert not validate_wallet_payload(payload, contract)["grounded"]
    payload["summary"]["text"] = "The wallet sent one asset in 3 distinct transactions."
    assert validate_wallet_payload(payload, contract)["grounded"]
    from src.agents.wallet_investigator import _attach_fact
    payload["summary"]["text"] = "Compare timestamps to check for recurring intervals."
    _attach_fact(payload, contract)
    assert "3 distinct transactions" in payload["summary"]["text"]
    assert validate_wallet_payload(payload, contract)["grounded"]


def test_validation_ignores_future_blocks_and_requires_two_classes():
    rows = [row(i) for i in range(1, 81)]
    case = dict(wallet=WALLET, target_block=rows[60]["block_number"], rows=rows,
                label=1, source="fixture")
    assert evaluate([case])["abstentions"] == {"insufficient_history": 1}
    case["target_block"] = rows[-1]["block_number"]
    assert evaluate([case])["metrics"] is None
    result = evaluate([case, dict(case, wallet=PEER, label=0)])
    assert result["scored"] == 2 and len(result["metrics"]) == 3


@pytest.mark.asyncio
async def test_cursor_overlap_repeated_cursor_and_timeout():
    a, b = dict(unique_id="a"), dict(unique_id="b")
    first = dict(transfers=[a], incoming_next_page_key="cursor")
    page = dict(transfers=[a,b], incoming_next_page_key="cursor")
    with patch.object(routes, "wallet_indexed_transfers", AsyncMock(return_value=page)) as fetch:
        result = await routes._history(WALLET, first)
        fetch.assert_awaited_once_with(WALLET, 50, None, "cursor", False, True, True, True)
        assert result["transfers"] == [a,b] and result["history_interrupted"]
        assert first["transfers"] == [a]
        fetch.side_effect = TimeoutError()
        partial = await routes._history(WALLET, first)
        assert partial["history_interrupted"] and partial["transfers"] == [a]


def test_review_uses_only_local_measurements():
    from src.agents.wallet_investigator import _review_payload, _review_request
    rows = [dict(row(i), from_address=f"0x{i:040x}", to_address=WALLET) for i in range(1, 106)]
    contract = build_wallet_evidence(analyze_wallet(WALLET, rows))
    prompt, schema = _review_request(contract)
    assert WALLET not in prompt and schema["required"] == ["topic", "review_step"]
    assert _review_payload({"review_step": "Check for 99 senders in the sample."}, contract) is None
    result = _review_payload({"topic": "timing", "review_step": "Compare adjacent blocks for closely timed deposits."}, contract)
    assert "105 senders" in result["summary"]["text"]
    assert validate_wallet_payload(result, contract)["grounded"]
    safe = _review_payload({"topic": "timing", "review_step": "Check 999 accounts"}, contract)
    assert "999" not in safe["summary"]["text"]
    assert validate_wallet_payload(safe, contract)["grounded"]


def test_future_duplicate_cannot_supersede_target():
    target = row(80)
    future = dict(target, block_number=target["block_number"]+1)
    case = dict(wallet=WALLET, target_block=target["block_number"], label=0,
                source="fixture", rows=[future, target])
    assert evaluate([case])["abstentions"] == {"insufficient_history": 1}


def test_benchmark_discloses_class_coverage_and_small_sample_uncertainty():
    from scripts.validate_wallet_model import _wilson
    rows = [row(i) for i in range(1, 81)]
    case = dict(wallet=WALLET, target_block=rows[-1]["block_number"], rows=rows,
                label=1, source="fixture")
    missing = dict(case, wallet="0x"+"3"*40, rows=[])
    report = evaluate([case, dict(case, wallet=PEER, label=0), missing])
    assert report["coverage"]["ordinary"]["fraction"] == 1
    assert report["coverage"]["unusual"] == dict(total=2, scored=1, abstained=1, fraction=.5)
    assert _wilson(0, 0) is None
    assert _wilson(1, 1)[0] == pytest.approx(.20655, abs=.0001)
    for result in report["metrics"].values():
        low, high = result["wilson95"]["recall"]
        assert low <= result["recall"] <= high
        assert high-low > .79


def test_review_distinguishes_repeat_peers_and_missing_dates():
    from src.agents.wallet_investigator import _review_payload
    rows = [dict(row(i), to_address=f"0x{i:040x}") for i in range(1, 5)]
    for group, count in [(rows, 0), (rows + [dict(row(6), to_address=rows[0]["to_address"])], 1)]:
        contract = build_wallet_evidence(analyze_wallet(WALLET, group))
        assert contract["findings"][0]["details"]["repeating_peers"] == count
        payload = _review_payload(dict(topic="timing", review_step="Check the confirmed fraud from this wallet."), contract)
        assert "linked block timestamps" in payload["summary"]["text"]
        assert validate_wallet_payload(payload, contract)["grounded"]


def test_synthetic_stress_against_count_baseline(capsys):
    from scripts.validate_wallet_model import controlled_cases
    cases = list(controlled_cases(24, start=100))
    for pattern in ("gap", "burst"):
        report = evaluate(c for c in cases if c["source"] in ("synthetic/control", "synthetic/"+pattern))
        assert report["scored"] == 48 and report["positives"] == 24
        with capsys.disabled():
            for model, metrics in report["metrics"].items():
                print(f"\nSynthetic {pattern} {model} TP={metrics['tp']} FP={metrics['fp']} FN={metrics['fn']}")


@pytest.mark.asyncio
async def test_independent_cursor_chains_and_limits():
    first = dict(transfers=[], outgoing_next_page_key="repeat", incoming_next_page_key="1")

    async def page(wallet, count, out, inc, *args):
        if out:
            return dict(transfers=[dict(unique_id="out")], outgoing_next_page_key=out)
        return dict(transfers=[dict(unique_id=inc, block_number_hex=hex(int(inc)))],
                    incoming_next_page_key=str(int(inc)+1))

    with patch.object(routes, "wallet_indexed_transfers", side_effect=page) as fetch:
        result = await routes._history(WALLET, first)
    assert result["interruptions"] == {"outgoing": "invalid_cursor"}
    assert result["direction_pages"] == {"outgoing": 2, "incoming": 5}
    assert result["incoming_next_page_key"] == "5" and result["outgoing_next_page_key"] is None
    assert result["returned"] == 5 and fetch.await_count == 5
    assert result["transfers"][0]["unique_id"] == "4"


@pytest.mark.asyncio
async def test_first_page_failure_preserves_other_direction():
    from time import monotonic
    from fastapi import HTTPException
    page = dict(transfers=[dict(unique_id="good")])
    with patch.object(routes, "wallet_indexed_transfers", side_effect=[TimeoutError(), page]):
        result = await routes._history(WALLET, await routes._first_sample(WALLET, monotonic()+2))
    assert result["interruptions"] == {"outgoing": "provider"}
    assert result["direction_pages"] == {"outgoing": 0, "incoming": 1}
    assert result["returned"] == 1
    with patch.object(routes, "wallet_indexed_transfers", side_effect=[TimeoutError(), dict(transfers=[])]):
        with pytest.raises(HTTPException):
            await routes._first_sample(WALLET, monotonic()+2)


def test_fallback_event_identity_ignores_metadata_key_order():
    a = dict(hash="tx", raw_contract={"address": "token", "decimals": 6})
    b = dict(a, raw_contract={"decimals": 6, "address": "token"})
    assert routes._event_key(a) == routes._event_key(b)
    assert routes._event_key(a) != routes._event_key(dict(a, token_id="2"))
