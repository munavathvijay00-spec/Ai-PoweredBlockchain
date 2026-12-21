"""Evidence-backed temporal graph analytics for investigated Ethereum wallets.

All findings are descriptive observations over sampled transfer evidence. They are not
fraud verdicts, ownership inference, taint propagation, or attribution. Asset amounts are
compared only within the same canonical asset key.
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

ADDRESS_PREFIX = "0x"


def _address(value: Any) -> str | None:
    text = str(value or "").lower()
    return text if re.fullmatch(r"0x[a-f0-9]{40}", text) else None


def _decimal(value: Any) -> Decimal | None:
    try:
        number = Decimal(str(value))
        return number if number.is_finite() and number >= 0 else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def _timestamp(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        dt = value
    elif value:
        try:
            dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    try:
        return dt.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None


def canonical_asset_key(row: dict[str, Any]) -> str:
    """Canonicalize assets without trusting non-unique token symbols."""
    category = str(row.get("category") or "").lower()
    contract = _address(row.get("contract_address"))
    if contract and category in {"erc721", "erc1155"}:
        token = str(row.get("token_id")).lower()
        if re.fullmatch(r"0x[a-f0-9]{1,64}|[0-9]{1,78}", token):
            number = int(token, 16 if token.startswith("0x") else 10)
            if number < 2**256:
                return f"eip155:1/{category}:{contract}/{number}"
        # A collection or batch alone cannot identify an individual token.
        return f"eip155:1/unverified-symbol:{category}:{contract}"
    if contract:
        return f"eip155:1/erc20:{contract}" if category == "erc20" else f"eip155:1/{category or 'token'}:{contract}"
    if category in {"external", "internal"}:
        return "eip155:1/native:ETH"
    symbol = str(row.get("asset") or "UNKNOWN").upper()
    return f"eip155:1/unverified-symbol:{symbol}"


def _evidence_ref(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "tx_hash": row.get("tx_hash"),
        "evidence_key": row.get("evidence_key"),
        "url": row.get("evidence_url"),
        "block_number": row.get("block_number"),
        "block_timestamp": row.get("block_timestamp"),
    }


def deduplicate(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen = set()
    result = []
    for row in rows:
        key = (
            row.get("evidence_key"), row.get("tx_hash"), row.get("category"),
            row.get("from_address"), row.get("to_address"), row.get("contract_address"),
            row.get("token_id"), row.get("value_text"), row.get("block_number"),
        )
        if key in seen:
            continue
        seen.add(key)
        result.append(row)
    return result


def _emit(findings: list[dict[str, Any]], code: str, title: str, rows: list[dict[str, Any]], explanation: str, **details: Any) -> None:
    evidence = []
    seen = set()
    for row in rows:
        ref = _evidence_ref(row)
        stable = (ref.get("tx_hash"), ref.get("evidence_key"))
        if stable in seen:
            continue
        seen.add(stable)
        evidence.append(ref)
        if len(evidence) >= 20:
            break
    if not evidence:
        return
    findings.append({
        "code": code,
        "title": title,
        "status": "review",
        "explanation": explanation,
        "details": details,
        "evidence": evidence,
        "not_a_fraud_verdict": True,
    })


def _peer_summary(rows, field):
    counts = Counter(_address(row[field]) for row in rows)
    repeats = sum(n > 1 for n in counts.values())
    peak = max(counts.values())
    dated = sum(_timestamp(row.get("block_timestamp")) is not None for row in rows)
    if not repeats:
        note = "Each peer appears once in this group."
    else:
        note = f"Peers with multiple transfers: {repeats}. Highest count for one peer: {peak}."
    if dated < len(rows):
        note += f" Timestamps available for {dated} of {len(rows)} transfers."
    return note, dict(repeating_peers=repeats, busiest_peer_transfers=peak, dated_transfers=dated)


def analyze_wallet(root: str, rows: list[dict[str, Any]], rapid_minutes: int = 30) -> dict[str, Any]:
    root = root.lower()
    records = deduplicate(rows)
    valid = [
        row for row in records
        if _address(row.get("from_address")) and _address(row.get("to_address"))
    ]
    ordered = sorted(
        valid,
        key=lambda row: (
            _timestamp(row.get("block_timestamp")) or datetime.min.replace(tzinfo=timezone.utc),
            int(row.get("block_number") or 0),
            str(row.get("tx_hash") or ""),
        ),
    )

    findings: list[dict[str, Any]] = []
    by_asset: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in ordered:
        row["canonical_asset_key"] = canonical_asset_key(row)
        by_asset[row["canonical_asset_key"]].append(row)

    counterparties = set()
    outgoing = []
    incoming = []
    for row in ordered:
        source = _address(row.get("from_address"))
        target = _address(row.get("to_address"))
        if source == root:
            outgoing.append(row)
            if target != root:
                counterparties.add(target)
        if target == root:
            incoming.append(row)
            if source != root:
                counterparties.add(source)

    # Fan-out and fan-in are grouped by canonical asset so unlike token units never mix.
    for asset_key, group in by_asset.items():
        if "unverified-symbol:" in asset_key:
            continue
        out_group = [row for row in group if _address(row.get("from_address")) == root and _address(row.get("to_address")) != root]
        in_group = [row for row in group if _address(row.get("to_address")) == root and _address(row.get("from_address")) != root]
        out_targets = {_address(row.get("to_address")) for row in out_group if _address(row.get("to_address")) != root}
        in_sources = {_address(row.get("from_address")) for row in in_group if _address(row.get("from_address")) != root}
        if len(out_targets) >= 3:
            note, stats = _peer_summary(out_group, "to_address")
            _emit(
                findings, "fan_out", "Observed fan-out from investigated wallet", list({_address(r["to_address"]): r for r in out_group}.values()),
                f"The wallet sent one asset to {len(out_targets)} recipients across {len(out_group)} transfers. {note}",
                asset_key=asset_key, unique_recipients=len(out_targets), transfer_count=len(out_group), **stats,
            )
        if len(in_sources) >= 3:
            note, stats = _peer_summary(in_group, "from_address")
            _emit(
                findings, "fan_in", "Observed fan-in to investigated wallet", list({_address(r["from_address"]): r for r in in_group}.values()),
                f"The wallet received {len(in_group)} transfers of one asset from {len(in_sources)} senders. {note}",
                asset_key=asset_key, unique_senders=len(in_sources), transfer_count=len(in_group), **stats,
            )

    # Rapid forwarding: receive then send same canonical asset soon afterwards. Values are
    # reported independently and never interpreted as taint or exact fund identity.
    rapid_seconds = max(1, rapid_minutes) * 60
    for asset_key, group in by_asset.items():
        if "unverified-symbol:" in asset_key:
            continue
        # One pass over ordered events. Same-time records cannot establish order.
        previous = None
        pending = None
        pairs = []
        for row in group:
            ts = _timestamp(row.get("block_timestamp"))
            source, target = _address(row["from_address"]), _address(row["to_address"])
            if not ts or source == target:
                continue
            if pending and pending[0] < ts:
                previous, pending = pending, None
            if target == root:
                pending = (ts, row)
            if source == root and previous and 0 < (ts - previous[0]).total_seconds() <= rapid_seconds:
                pairs.extend([previous[1], row])
                if len(pairs) >= 20:
                    break
        if pairs:
            _emit(
                findings, "rapid_forwarding", "Rapid same-asset forwarding observed", pairs,
                f"A receive event was followed by an outgoing event for the same canonical asset within {rapid_minutes} minutes.",
                asset_key=asset_key, window_minutes=rapid_minutes,
            )

    # Branch reconvergence uses observed two-hop sampled evidence only: the root sends to two
    # or more distinct first-hop branches and those branches later send to one same address.
    # Store both legs of each supported path. A matching symbol is insufficient.
    first = {}
    returns = set()
    branches = defaultdict(dict)
    for row in ordered:
        asset = row["canonical_asset_key"]
        source, target = _address(row["from_address"]), _address(row["to_address"])
        ts = _timestamp(row.get("block_timestamp"))
        if not ts or "unverified-symbol:" in asset or source == target:
            continue
        if source == root:
            first.setdefault((asset, target), (ts, row))
            continue
        entry = first.get((asset, source))
        if not entry or ts <= entry[0]:
            continue
        if target == root:
            if (asset, source) not in returns:
                _emit(findings, "observed_return", "Same-asset return observed", [entry[1], row],
                      "The wallet sent an asset to a peer and later received the same asset type from that peer. The records do not establish that the same funds returned.",
                      asset_key=asset, peer=source, elapsed_seconds=int((ts-entry[0]).total_seconds()))
                returns.add((asset, source))
        else:
            branches[(asset, target)].setdefault(source, (entry[1], row))
    for (asset_key, target), paths in branches.items():
        if len(paths) >= 2:
            evidence = [leg for pair in paths.values() for leg in pair]
            _emit(findings, "branch_reconvergence", "Observed branch reconvergence", evidence,
                  "Two or more observed first-hop recipients later transferred the same canonical asset to one common downstream address.",
                  asset_key=asset_key, branch_count=len(paths), downstream_address=target)

    # Repeated-pair relationships can matter operationally, but remain descriptive.
    pair_rows: dict[tuple[str, str, str], list[dict[str, Any]]] = defaultdict(list)
    for row in ordered:
        pair_rows[(_address(row.get("from_address")), _address(row.get("to_address")), row["canonical_asset_key"])].append(row)
    for (source, target, asset_key), group in pair_rows.items():
        if "unverified-symbol:" in asset_key:
            continue
        distinct = {r["tx_hash"]: r for r in group if r.get("tx_hash")}
        if len(distinct) >= 3:
            relation = ("The wallet sent the same asset to one peer" if source == root else
                        "The wallet received the same asset from one peer" if target == root else
                        "One sender transferred the same asset to one recipient")
            _emit(
                findings, "repeated_pair", "Repeated observed transfer relationship", list(distinct.values()),
                f"{relation} in {len(distinct)} distinct transactions. Compare amounts and intervals before inferring a recurring payment.",
                source=source, target=target, asset_key=asset_key, transaction_count=len(distinct),
            )

    asset_counts = Counter(row["canonical_asset_key"] for row in ordered)
    return {
        "root": root,
        "record_count": len(ordered),
        "incoming_records": len(incoming),
        "outgoing_records": len(outgoing),
        "unique_counterparties": len(counterparties),
        "canonical_assets": [
            {"asset_key": key, "records": count}
            for key, count in asset_counts.most_common()
        ],
        "findings": findings,
        "finding_count": len(findings),
        "scope": "Observed sampled transfer evidence only; two-hop findings require overlapping sampled evidence for the involved addresses.",
        "limitations": [
            "No finding proves ownership, intent, criminality, sanctions exposure, laundering, or taint.",
            "Amounts are never aggregated across different canonical assets.",
            "Provider transfer views are not complete EVM execution traces.",
            "Absence of a finding can result from incomplete pagination or cache coverage.",
        ],
    }
