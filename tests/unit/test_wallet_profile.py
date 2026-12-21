from datetime import datetime, timedelta, timezone

from src.forensics.wallet_analysis import analyze_wallet
from src.ml.wallet_profile import prepare, profile
from src.agents.wallet_questions import answer, local_plan
from src.agents.wallet_investigator import build_wallet_evidence, validate_wallet_payload

ROOT, A, B, C = ["0x"+str(i)*40 for i in range(1,5)]


def event(i, src=ROOT, dst=A):
    return dict(from_address=src, to_address=dst, category="external", value_text="1",
                block_timestamp=datetime(2024,1,1,tzinfo=timezone.utc)+timedelta(minutes=i),
                block_number=100+i, tx_hash="0x"+f"{i:064x}", evidence_key=f"e{i}")


def test_cache_cleaning():
    r = event(1)
    rows,q = prepare(ROOT, [r,r,dict(r,evidence_key="second"),event(2,ROOT,ROOT),
                            dict(r,tx_hash="fake"),event(4,B,C),dict(event(5),block_timestamp=None)])
    assert len(rows)==3 and q["duplicates"]==1 and q["self_transfers"]==1
    assert q["invalid"]==2 and q["missing_time"]==1
    assert profile(ROOT,rows)["status"]=="insufficient_history"


def test_reconvergence_requires_order_and_asset():
    rows=[event(5),event(6,ROOT,B),event(1,A,C),event(2,B,C)]
    assert "branch_reconvergence" not in [f["code"] for f in analyze_wallet(ROOT,rows)["findings"]]
    rows[2:]=[event(7,A,C),dict(event(8,B,C),category="erc20",contract_address=C)]
    assert "branch_reconvergence" not in [f["code"] for f in analyze_wallet(ROOT,rows)["findings"]]
    rows[-1]=event(8,B,C)
    assert "branch_reconvergence" in [f["code"] for f in analyze_wallet(ROOT,rows)["findings"]]


def test_model_reproducible_and_bounded():
    rows=[event(i,ROOT if i%3 else B,A if i%3 else ROOT) for i in range(90)]
    rows.extend(dict(event(90+j,ROOT,"0x"+f"{j+20:040x}"),block_number=190) for j in range(15))
    result=profile(ROOT,rows)
    assert result==profile(ROOT,rows[::-1])
    assert result["training"]+result["calibration"]+2==result["active_blocks"]
    assert result["block"]==190 and result["differences"]
    assert 0<=result["percentile"]<=100
    assert profile(ROOT,[event(i) for i in range(90)])["status"]=="constant_history"


def test_question_refs_and_caveats():
    rows,q=prepare(ROOT,[event(1),event(2),event(3,B,ROOT)])
    result=answer("senders", ROOT, rows, analyze_wallet(ROOT,rows), q, {})
    assert result["hashes"]==[event(3)["tx_hash"]]
    assert local_plan("Show evidence","senders")=="senders"
    assert local_plan("Who owns this wallet?","")=="unsupported"
    assert local_plan("Who received the most transfers?","")=="recipients"


def test_rejects_unsupported_identity_and_hash():
    analysis=analyze_wallet(ROOT,[event(1),event(2),event(3)])
    contract=build_wallet_evidence(analysis)
    for text in ["The wallet owns the other wallet.", "Check "+event(9)["tx_hash"],"Sent 155 transfers."]:
        payload=dict(summary=dict(text=text,finding_ids=["F1"]),claims=[],uncertainty="Review")
        assert not validate_wallet_payload(payload,contract)["grounded"]


def test_indexed_provider_sample():
    from src.ml.wallet_profile import indexed_rows
    item = dict(hash="0x"+"b"*64, from_address=A, to_address=ROOT, unique_id="log1",
                block_number_hex="0x20", category="erc20", raw_contract={"address": B},
                metadata={"blockTimestamp": "2025-01-01T00:00:00Z"})
    rows, quality = prepare(ROOT, indexed_rows([item, item, dict(item, unique_id="log2", metadata=None)]))
    assert len(rows) == 2 and quality["missing_time"] == 1
    assert rows[0]["contract_address"] == B and rows[0]["block_number"] == 32


def test_training_must_vary_before_calibration():
    rows = [event(i) for i in range(70)] + [event(i, B, ROOT) for i in range(70, 90)]
    assert profile(ROOT, rows)["status"] == "constant_history"


def test_nft_identity_and_missing_id():
    from src.forensics.wallet_analysis import canonical_asset_key
    item = dict(category="erc721", contract_address=A)
    def key(value):
        return canonical_asset_key(dict(item, token_id=value))
    assert key(0) == key("0x00") != key(1)
    assert "unverified-symbol:" in key(None)
    rows = [dict(event(i), **item, token_id=i) for i in range(5)]
    assert not analyze_wallet(ROOT, rows)["findings"]


def test_extreme_metadata_is_not_used_as_time_or_block():
    rows, quality = prepare(ROOT, [dict(event(1), block_number=2**80,
                                      block_timestamp="0001-01-01T00:00:00+12:00")])
    assert quality["missing_time"] == 1 and rows[0]["block_number"] is None


def test_all_citations_must_have_evidence():
    contract = {"findings": [{"finding_id": "F1", "transaction_hashes": [event(1)["tx_hash"]]},
                             {"finding_id": "F2", "transaction_hashes": []}]}
    payload = dict(summary=dict(text="Observed transfers", finding_ids=["F1", "F2"]),
                   claims=[], uncertainty="Limited sample")
    assert not validate_wallet_payload(payload, contract)["grounded"]
    payload["summary"].update(finding_ids=["F1"], extra="unsupported text")
    assert not validate_wallet_payload(payload, contract)["grounded"]
    assert local_plan("sources", "patterns") == "patterns"


def test_partial_provider_rows_preserve_fallbacks_and_count_invalid():
    from src.ml.wallet_profile import indexed_rows
    good = event(42)
    good["provider_unique_id"] = "event42"
    rows, quality = prepare(ROOT, indexed_rows([None, good, good, dict(good, unique_id=["bad"])]))
    assert len(rows) == 1
    assert rows[0]["block_number"] == good["block_number"]
    assert rows[0]["block_timestamp"] is not None
    assert quality["invalid"] == 2 and quality["duplicates"] == 1
