import unittest

import numpy as np

from src.agents.evidence_contract import build_evidence_contract, render_validated_payload, validate_claims_payload
from src.ml.independent_model import holdout_audit


class EvidenceTests(unittest.TestCase):
    def test_citations(self):
        sender, recipient = "0x" + "a" * 40, "0x" + "b" * 40
        contract = build_evidence_contract({"from_address": sender, "to_address": recipient}, [])
        payload = {"summary": {"text": f"Sender is {sender}", "evidence_ids": ["E1"]},
                   "claims": [], "uncertainty": "Invented fact"}
        self.assertTrue(validate_claims_payload(payload, contract)["grounded"])
        self.assertNotIn("Invented fact", render_validated_payload(payload))
        payload["summary"]["text"] = f"Sender is {recipient}"
        self.assertFalse(validate_claims_payload(payload, contract)["grounded"])
        payload["summary"]["evidence_ids"] = ["E1", "E2"]
        self.assertFalse(validate_claims_payload(payload, contract)["grounded"])

    def test_mixed_citations(self):
        contract = build_evidence_contract({"block_number": 41, "risk_score": 12}, [])
        payload = {"summary": {"text": "Risk score is 41", "evidence_ids": ["E1", "E2"]},
                   "claims": [], "uncertainty": "Review required."}
        self.assertFalse(validate_claims_payload(payload, contract)["grounded"])
        payload["summary"]["text"] = "Risk score is 12 out of 100"
        self.assertTrue(validate_claims_payload(payload, contract)["grounded"])

    def test_holdout(self):
        report = holdout_audit(np.array([0, 0, 1, 1]), np.full(4, .5), np.array([0., .5, .2, 1.]), .5)
        self.assertEqual(report["false_positive_rate"], .5)
        self.assertEqual(report["false_negative_rate"], .5)
        self.assertAlmostEqual(report["expected_calibration_error"], .325)
        self.assertAlmostEqual(report["raw_brier"], .25)
        self.assertAlmostEqual(report["calibrated_brier"], .2225)
        self.assertEqual(sum(item["count"] for item in report["bins"]), 4)

    def test_missing_negatives(self):
        self.assertIsNone(holdout_audit(np.ones(2), np.ones(2), np.ones(2), .5)["false_positive_rate"])
