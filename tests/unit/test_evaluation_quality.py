import math
from unittest.mock import Mock

import pytest

from src.api import evaluation_routes as routes
from src.risk.evaluation import evaluate_predictions
from src.risk.external_benchmark import _normalize_row
from src.risk.threshold_diagnostics import threshold_diagnostics


def evaluate(pairs):
    return evaluate_predictions([
        {"case_id": str(i), "label": label, "prediction": prediction}
        for i, (label, prediction) in enumerate(pairs)
    ])


@pytest.mark.parametrize("label", [True, False, 0.5, 1.2, "1.0", None])
def test_invalid_labels_never_become_ground_truth(label):
    row = {"tx_hash": "0x" + "a" * 64, "label": label}
    assert _normalize_row({"row_idx": 1, "row": row}) is None
    with pytest.raises(ValueError):
        routes.DetectionLabelInput(**row, label_source="audit", label_reference="record")


def test_selective_accuracy_and_missed_alerts():
    result = evaluate([(1, 1), (0, 0), (1, "abstain"), (0, "abstain"), (1, 0)])
    assert result["accuracy"] == 2 / 5
    assert result["decided_accuracy"] == 2 / 3
    assert result["positive_decision_coverage"] == 2 / 3
    assert result["negative_decision_coverage"] == 1 / 2
    assert result["missed_alerts"] == 2
    assert result["decided_recall"] == 1 / 2
    assert result["recall"] == 1 / 3
    low, high = result["confidence_intervals_95"]["decision_coverage"]
    assert low < 3 / 5 < high


def test_abstention_only_run_cannot_publish():
    result = evaluate([(0, "abstain"), (1, "abstain")] * 20)
    assert result["decided_accuracy"] is None
    assert "no_decisions" in routes._publication_gate(result)["reasons"]


def test_no_alerts_clear_previous_precision(monkeypatch):
    for name in ("precision", "recall", "coverage", "sample_size"):
        monkeypatch.setattr(routes, "risk_benchmark_" + name, Mock())
    routes._publish(evaluate([(0, 0), (1, 1)] * 20))
    routes.risk_benchmark_precision.set.assert_called_with(1.0)
    routes._publish(evaluate([(0, 0), (1, 0)] * 20))
    assert math.isnan(routes.risk_benchmark_precision.set.call_args.args[0])
    routes.risk_benchmark_recall.set.assert_called_with(0.0)


@pytest.mark.parametrize("threshold", [True, 20.5, -1, 101])
def test_threshold_matches_reported_value(threshold):
    with pytest.raises(ValueError):
        threshold_diagnostics([{"case_id": "one", "label": 1, "score": 20,
                                "usable_evidence": True}], thresholds=[threshold])
