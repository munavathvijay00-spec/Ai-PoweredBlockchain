"""Offline checks of the wallet AI contract and chronological ML boundaries."""
import asyncio
import json

import pytest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from src.agents import wallet_investigator as investigator
from src.agents import wallet_questions as questions
from src.ml.wallet_profile import profile, MIN_BLOCKS


@pytest.mark.asyncio
async def test_groq_contract_and_safe_fallbacks():
    analysis = {"record_count": 3, "findings": [{
        "title": "Observed fan-out", "code": "fan_out",
        "explanation": "Observed transfers to 3 recipients.",
        "details": {"unique_recipients": 3},
        "evidence": [{"tx_hash": "0x" + "a" * 64}],
    }]}
    engine = SimpleNamespace(provider="groq", model="offline-test", _semaphore=asyncio.Semaphore(1),
                             _provider_configured=lambda: True, _call_groq=AsyncMock())
    payload = {"summary": {"text": "Observed transfers to 3 recipients.", "finding_ids": ["F1"]},
               "claims": [], "uncertainty": "Limited coverage"}
    with patch.object(investigator, "get_explainer", return_value=engine):
        engine._call_groq.return_value = json.dumps(payload)
        result = await investigator.investigate_wallet(analysis)
        assert result["ai_used"] and result["status"] == "grounded_ai"
        assert engine._call_groq.await_args.kwargs["json_mode"]
        assert "0x" + "a" * 64 not in engine._call_groq.await_args.args[0]
        schema = engine._call_groq.await_args.kwargs["schema"]
        assert schema["properties"]["summary"]["properties"]["finding_ids"]["items"]["enum"] == ["F1"]
        payload["summary"]["finding_ids"] = ["F999"]
        for reply, status in [(json.dumps(payload), "grounding_rejected"),
                              ("invalid", "structured_parse_rejected")]:
            engine._call_groq.return_value = reply
            result = await investigator.investigate_wallet(analysis)
            assert result["status"] == status and not result["ai_used"]
            assert "[F1]" in result["explanation"] and "F999" not in result["explanation"]
        engine._call_groq.side_effect = TimeoutError()
        result = await investigator.investigate_wallet(analysis)
        assert not result["ai_used"] and result["status"] == "provider_no_output"
    with patch.object(questions, "get_explainer", return_value=engine):
        engine._call_groq.reset_mock()
        assert (await questions.plan("Top senders", "", False)) == ("senders", "local")
        for private in ("api_key example", "gsk_example", "seed-phrase", "a"*64):
            assert (await questions.plan(private, "", True))[1] == "local"
        engine._call_groq.assert_not_awaited()
        assert (await questions.plan("Top senders", "", True)) == ("senders", "local_fallback")
        engine._call_groq.side_effect = None
        engine._call_groq.return_value = '{"task":"senders"}'
        assert (await questions.plan("Top senders", "", True)) == ("senders", "model_planned")
        assert engine._call_groq.await_args.kwargs["schema"]["additionalProperties"] is False


def test_wallet_model_chronological_boundaries():
    wallet = "0x" + "1"*40
    rows = [dict(block_number=i+i//4, tx_hash="0x"+f"{i:064x}", category="external",
                 from_address=wallet, to_address="0x"+f"{i%5:040x}") for i in range(1, 702)]
    assert profile(wallet, rows[:MIN_BLOCKS-1])["status"] == "insufficient_history"
    for size in (MIN_BLOCKS, 701):
        sample = rows[:size]
        result = profile(wallet, sample)
        assert result["status"] == "scored"
        assert result["training"] + result["calibration"] + 1 == min(601, size-1)
        assert result["hashes"] == [sample[-1]["tx_hash"]]
        assert result == profile(wallet, list(reversed(sample)))
