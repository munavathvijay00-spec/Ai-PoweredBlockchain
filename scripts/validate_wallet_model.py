"""Run python -m scripts.validate_wallet_model [independent_cases.jsonl].

Each real case needs wallet, target_block, rows (raw wallet transfer evidence),
label (1 unusual block, 0 ordinary block), and source (adjudication reference).
Use one independently adjudicated target per wallet. Address reputation labels
cannot stand in for block labels. The 95th percentile cutoff is fixed in advance.
"""
import json
import random
import re
import sys
from collections import Counter
from statistics import median
from math import sqrt

from src.ml.wallet_profile import observations, prepare, profile

CUTOFF = 95


def _through_target(rows, target):
    # Filter before deduplication so future copies cannot hide historical events.
    for row in rows:
        try:
            block = int(str(row.get("block_number")))
        except (TypeError, ValueError):
            continue
        if 0 < block <= target:
            yield row


def _wilson(events, total):
    """95% Wilson interval under the independent-wallet sampling assumption."""
    if not total:
        return None
    z = 1.95996398454
    rate = events / total
    denominator = 1 + z*z/total
    center = (rate + z*z/(2*total)) / denominator
    half = z * sqrt(rate*(1-rate)/total + z*z/(4*total*total)) / denominator
    return [max(0., center-half), min(1., center+half)]


def evaluate(cases):
    seen, skipped, scored = set(), Counter(), []
    totals = Counter()
    for case in cases:
        wallet = case["wallet"].lower()
        target = case["target_block"]
        label = case["label"]
        if (not re.fullmatch(r"0x[a-f0-9]{40}", wallet) or wallet in seen or type(target) is not int or target <= 0 or
                type(label) is not int or label not in (0, 1) or not case["source"].strip()):
            raise ValueError("Require unique wallets, block numbers, binary labels and sources")
        seen.add(wallet)
        totals[label] += 1
        rows, _ = prepare(wallet, list(_through_target(case["rows"], target)))
        if not any(r["block_number"] == target for r in rows):
            skipped["missing_target"] += 1
            continue
        result = profile(wallet, rows)
        if result["status"] != "scored":
            skipped[result["status"]] += 1
            continue
        counts = [v[0] for _, v, _ in observations(wallet, rows)]
        comparison = counts[-result["calibration"]-1:-1]
        baseline = round(100 * sum(c < counts[-1] for c in comparison) / len(comparison), 1)
        scored.append((label, result["percentile"], baseline, result["forest_percentile"]))
    report = dict(wallets=len(seen), scored=len(scored), abstentions=dict(skipped),
                  positives=sum(x[0] for x in scored), cutoff=CUTOFF)
    # Report exclusions separately for each class so selective abstention is visible.
    report["coverage"] = {}
    for label, name in enumerate(("ordinary", "unusual")):
        n = sum(row[0] == label for row in scored)
        report["coverage"][name] = dict(total=totals[label], scored=n, abstained=totals[label]-n,
                                        fraction=n/totals[label] if totals[label] else None)
    if len({x[0] for x in scored}) < 2:
        return dict(report, metrics=None, reason="Both classes required among scored blocks")
    from sklearn.metrics import average_precision_score, confusion_matrix
    labels = [x[0] for x in scored]
    metrics = {}
    for i, name in enumerate(("forest_with_range_check", "transfer_count", "isolation_forest"), 1):
        ranks = [x[i] for x in scored]
        tn, fp, fn, tp = map(int, confusion_matrix(labels, [int(v >= CUTOFF) for v in ranks]).ravel())
        metrics[name] = dict(tp=tp, fp=fp, tn=tn, fn=fn, recall=tp/(tp+fn),
                             precision=tp/(tp+fp) if tp+fp else None,
                             f1=2*tp/(2*tp+fp+fn), false_positive_rate=fp/(fp+tn),
                             wilson95=dict(precision=_wilson(tp, tp+fp), recall=_wilson(tp, tp+fn),
                                           false_positive_rate=_wilson(fp, fp+tn)),
                             average_precision=float(average_precision_score(labels, ranks)))
    return dict(report, metrics=metrics)


def controlled_cases(trials=12, start=0):
    """Synthetic controls, high volume and long gaps with unchanged volume."""
    for i in range(start, start+trials):
        for scenario in ("control", "burst", "gap"):
            rng = random.Random(i)
            wallet = f"0x{1000+3*i+('control','burst','gap').index(scenario):040x}"
            rows, block = [], 0
            for j in range(101):
                block += rng.randint(1, 5)
                count = rng.randint(1, 3)
                if j == 100:
                    if scenario == "gap":
                        block += 1000
                    if scenario == "burst":
                        count += 15
                for k in range(count):
                    peer = rng.randint(1, 12)
                    rows.append(dict(from_address=wallet, to_address=f"0x{peer:040x}",
                                     category="external", block_number=block,
                                     tx_hash=f"0x{len(rows)+1:064x}"))
            yield dict(wallet=wallet, target_block=block, rows=rows,
                       label=int(scenario != "control"), source="synthetic/"+scenario)


def sensitivity(trials=20):
    wallet = "0x" + "1"*40
    pairs = []
    for seed in range(trials):
        rng, rows, block = random.Random(seed), [], 100

        def event(peer):
            return dict(from_address=wallet, to_address=f"0x{peer:040x}", category="external",
                        tx_hash=f"0x{len(rows)+1:064x}", block_number=block)

        for _ in range(100):
            block += rng.randint(1, 5)
            for _ in range(rng.randint(1, 3)):
                rows.append(event(rng.randint(1, 12)))
        before = profile(wallet, rows)["percentile"]
        for peer in range(100, 115):
            rows.append(event(peer))
        pairs.append((before, profile(wallet, rows)["percentile"]))
    return dict(experiment="Synthetic 15-peer burst, not fraud accuracy", trials=trials,
                higher=sum(a < b for a,b in pairs), ties=sum(a == b for a,b in pairs),
                lower=sum(a > b for a,b in pairs), medians=list(map(median, zip(*pairs))))


if __name__ == "__main__":
    if len(sys.argv) == 1:
        print(json.dumps(dict(sensitivity=sensitivity(), synthetic_stress=evaluate(controlled_cases())), indent=2))
    else:
        with open(sys.argv[1], encoding="utf8") as stream:
            print(json.dumps(evaluate(json.loads(line) for line in stream if line.strip()), indent=2))
