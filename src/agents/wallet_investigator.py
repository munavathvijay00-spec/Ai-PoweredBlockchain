"""Fail-closed wallet-level AI reasoning over forensic findings.

The model may organize and explain findings, but it cannot create blockchain facts. Every
factual statement must cite one or more finding IDs produced by deterministic forensic
analysis. Invalid model output is discarded in favor of the deterministic report.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any

from src.agents.explainer import get_explainer

NUMBER_RE = re.compile(r"(?<![A-Za-z])\d[\d,]*(?:\.\d+)?")
SENSITIVE_TERMS = (
    "fraud", "fraudulent", "scam", "phishing", "sanction", "ofac", "mixer",
    "launder", "criminal", "stolen", "hack", "hacker", "malicious", "taint",
)


def _numbers(text: str) -> set[str]:
    without_hex = re.sub(r"0x[a-fA-F0-9]+", "", text or "")
    return {item.replace(",", "") for item in NUMBER_RE.findall(without_hex)}


def build_wallet_evidence(analysis: dict[str, Any]) -> dict[str, Any]:
    findings = []
    for index, finding in enumerate(analysis.get("findings") or [], start=1):
        evidence = finding.get("evidence") or []
        findings.append({
            "finding_id": f"F{index}",
            "code": finding.get("code"),
            "title": finding.get("title"),
            "explanation": finding.get("explanation"),
            "details": finding.get("details") or {},
            "transaction_hashes": [item.get("tx_hash") for item in evidence if item.get("tx_hash")][:20],
        })
    return {
        "contract_version": "wallet-investigation-1.0",
        "root": analysis.get("root"),
        "record_count": analysis.get("record_count", 0),
        "incoming_records": analysis.get("incoming_records", 0),
        "outgoing_records": analysis.get("outgoing_records", 0),
        "unique_counterparties": analysis.get("unique_counterparties", 0),
        "findings": findings,
        "limitations": analysis.get("limitations") or [],
    }


def deterministic_wallet_report(contract: dict[str, Any]) -> str:
    findings = contract.get("findings") or []
    if not findings:
        return (
            f"Observed {contract.get('record_count', 0)} sampled transfer records for the investigated wallet. "
            "No supported forensic pattern was identified in the currently loaded evidence; absence of a finding is not evidence of benign activity."
        )
    parts = []
    for finding in findings[:4]:
        parts.append(f"[{finding['finding_id']}] {finding.get('title')}: {finding.get('explanation')}")
    return " ".join(parts) + " These observations are review cues, not proof of wrongdoing or ownership."


def _support_text(contract: dict[str, Any], refs: set[str]) -> str:
    chunks = []
    for item in contract.get("findings") or []:
        if item.get("finding_id") in refs:
            # IDs, hashes and contract keys must never license a numeric claim.
            details = {k: v for k,v in (item.get("details") or {}).items()
                       if isinstance(v, (int, float)) and not isinstance(v, bool)}
            chunks.extend([str(item.get("title")), str(item.get("explanation")), json.dumps(details)])
    return " ".join(chunks)


def validate_wallet_payload(payload: Any, contract: dict[str, Any]) -> dict[str, Any]:
    reasons: list[str] = []
    allowed = {item.get("finding_id") for item in contract.get("findings") or []}
    allowed.discard(None)
    if not isinstance(payload, dict):
        return {"grounded": False, "reasons": ["payload_not_object"]}

    if set(payload) - {"summary", "claims", "uncertainty"}:
        reasons.append("unexpected_fields")
    statements = []
    summary = payload.get("summary")
    if isinstance(summary, dict):
        statements.append(("summary", summary))
    else:
        reasons.append("summary_not_object")
    claims = payload.get("claims")
    if not isinstance(claims, list):
        reasons.append("claims_not_array")
        claims = []
    if len(claims) > 5:
        reasons.append("too_many_claims")
    for index, claim in enumerate(claims):
        statements.append((f"claim_{index}", claim))

    for prefix, statement in statements:
        if not isinstance(statement, dict):
            reasons.append(f"{prefix}_not_object")
            continue
        if set(statement) - {"text", "finding_ids"}:
            reasons.append(f"{prefix}_unexpected_fields")
        text = statement.get("text")
        refs = statement.get("finding_ids")
        if not isinstance(text, str) or not text.strip():
            reasons.append(f"{prefix}_missing_text")
            continue
        if not isinstance(refs, list) or not refs:
            reasons.append(f"{prefix}_uncited")
            continue
        if not all(isinstance(ref, str) for ref in refs):
            reasons.append(f"{prefix}_invalid_refs")
            continue
        normalized = set(refs)
        unknown = normalized - allowed
        if unknown:
            reasons.append(f"{prefix}_unknown_refs:" + ",".join(sorted(unknown)))
            continue
        cited = [f for f in contract["findings"] if f["finding_id"] in normalized]
        if len(cited) != 1:
            reasons.append(f"{prefix}_mixed_findings")
            continue
        finding = cited[0]
        counts = finding.get("details") or {}
        required = {"fan_in": "unique_senders", "fan_out": "unique_recipients",
                    "repeated_pair": "transaction_count", "rapid_forwarding": "window_minutes",
                    "observed_return": "elapsed_seconds", "branch_reconvergence": "branch_count"}
        metric = required.get(finding.get("code"))
        if metric in counts and str(counts[metric]) not in _numbers(text):
            reasons.append(f"{prefix}_missing_metric")
        units = {"transaction_count": r"transactions?", "unique_senders": r"senders?|sources?|addresses|peers?",
                 "unique_recipients": r"recipients?|destinations?|addresses|peers?",
                 "window_minutes": r"minutes?|mins?", "elapsed_seconds": r"seconds?|secs?",
                 "branch_count": r"branches|paths|recipients"}
        if metric in counts:
            number = re.escape(str(counts[metric]))
            if not re.search(rf"\b{number}\s+(?:(?:unique|distinct|different|observed|direct|separate|active|individual|first-hop)\s+)*(?:{units[metric]})\b", text, re.I):
                reasons.append(f"{prefix}_wrong_unit")
        if re.search(r"\b(?:proven|obviously|definitely|clearly|always|never|all time|legitimate|illegal)\b", text, re.I):
            reasons.append(f"{prefix}_unsupported_certainty")
        support = _support_text(contract, normalized)
        if re.search(r"0x[a-fA-F0-9]{6,}|https?://", text):
            reasons.append(f"{prefix}_inline_identifier")
        if len(text) > 650 or re.search(r"\b(owns?|owner|controls?|guaranteed|certainly|safe wallet|same person|same entity)\b", text, re.I):
            reasons.append(f"{prefix}_attribution_or_overclaim")
        if not all(f.get("transaction_hashes") for f in contract.get("findings", []) if f.get("finding_id") in normalized):
            reasons.append(f"{prefix}_missing_evidence")
        unsupported_numbers = _numbers(text) - _numbers(support)
        if unsupported_numbers:
            reasons.append(f"{prefix}_unsupported_numbers:" + ",".join(sorted(unsupported_numbers)))
        lower = text.lower()
        support_lower = support.lower()
        sensitive = [term for term in SENSITIVE_TERMS if term in lower and term not in support_lower]
        if sensitive:
            reasons.append(f"{prefix}_unsupported_sensitive:" + ",".join(sorted(sensitive)))
        if any(phrase in lower for phrase in ("definitely", "confirmed fraud", "proves", "is criminal")):
            reasons.append(f"{prefix}_overclaim")

    uncertainty = payload.get("uncertainty")
    if not isinstance(uncertainty, str) or not uncertainty.strip():
        reasons.append("missing_uncertainty")
    return {"grounded": not reasons, "reasons": reasons, "claim_count": len(claims)}


def _schema(contract):
    ids = [f["finding_id"] for f in contract["findings"]]
    statement = {
        "type": "object", "additionalProperties": False, "required": ["text", "finding_ids"],
        "properties": {"text": {"type": "string"},
                       "finding_ids": {"type": "array", "items": {"type": "string", "enum": ids}}},
    }
    return {"type": "object", "additionalProperties": False,
            "required": ["summary", "claims", "uncertainty"],
            "properties": {"summary": statement, "claims": {"type": "array", "items": statement},
                           "uncertainty": {"type": "string"}}}


def _fact(finding):
    details = finding["details"]
    code = finding["code"]
    if code in {"fan_in", "fan_out"} and "repeating_peers" in details:
        return finding["explanation"]
    if code == "observed_return" and "elapsed_seconds" in details:
        return f"The peer sent the same asset type back after {details['elapsed_seconds']} seconds."
    if code == "branch_reconvergence" and "branch_count" in details:
        return f"Transfers from {details['branch_count']} branches reached one downstream address."
    return (finding["explanation"] or "").split(". ")[0].rstrip(".") + "."


def _prompt(contract: dict[str, Any]) -> str:
    primary = contract["findings"][0]
    template = {"summary": {"text": "Check ...", "finding_ids": [primary["finding_id"]]},
                "claims": [], "uncertainty": "Limited sample"}
    return ("Write one short practical step for reviewing this transfer pattern. "
            "Begin with Check or Compare. Explain what to look for in the linked records "
            "and why it matters. Do not repeat the observation or add numbers, addresses, "
            "claims of misconduct, motives or new facts. Avoid assuming amounts or timing. "
            "Return only JSON using this exact template, replacing only the text field: "
            + json.dumps(template) + " Observation: " + _fact(primary))


def _review_options(contract):
    code = contract["findings"][0]["code"]
    options = {
        "timing": "Compare block times to distinguish clustered activity from a recurring schedule.",
        "amounts": "Compare amounts within the same asset to see whether a common amount recurs.",
    }
    if code in {"fan_in", "fan_out"}:
        details = contract["findings"][0]["details"]
        if details.get("repeating_peers"):
            options["distribution"] = "Compare repeat peers with single-transfer peers to see which group drives activity."
        else:
            options["distribution"] = "Check earlier records for the same peers before treating these relationships as new."
        if details.get("dated_transfers", 2) < 2:
            options["timing"] = "Check the linked block timestamps before drawing conclusions about transfer intervals."
    if code == "repeated_pair":
        options["intervals"] = "Compare time gaps between consecutive transactions for a regular payment interval."
    if code in {"rapid_forwarding", "observed_return"}:
        options["sequence"] = "Check intervening transfers before linking the receipt to the later payment."
    return options


def _review_request(contract):
    fact = _fact(contract["findings"][0])
    options = _review_options(contract)
    prompt = ("Given this Ethereum observation, suggest one concrete check of the transaction "
              "records that could help interpret it. Explain what to compare and why. "
              "Use one imperative sentence beginning with Check or Compare. No numbers, "
              "identifiers, conclusions or claims about motives. Return JSON with topic "
              "and review_step. Choose the most relevant topic from these options and "
              "write a specific review_step for that topic: " + json.dumps(options) +
              " Observation: " + fact)
    schema = {"type": "object", "additionalProperties": False, "required": ["topic", "review_step"],
              "properties": {"topic": {"type": "string", "enum": list(options)},
                             "review_step": {"type": "string"}}}
    return prompt, schema


def _review_payload(reply, contract):
    if not isinstance(reply, dict) or set(reply) != {"topic", "review_step"}:
        return None
    options = _review_options(contract)
    topic = reply["topic"]
    if not isinstance(topic, str) or topic not in options:
        return None
    step = str(reply["review_step"]).strip()
    first = contract["findings"][0]
    if (not re.match(r"^(Check|Compare) ", step, re.I) or re.search(r"\d", step)
            or len(step.split()) < 6 or len(step) > 290):
        step = options[topic]
    if first["code"] in {"fan_in", "fan_out"}:
        # Use the selected topic with local wording. Free prose can contradict the counts.
        step = options[topic]
    return {"summary": {"text": _fact(first) + " " + step, "finding_ids": [first["finding_id"]]},
            "claims": [], "uncertainty": "Limited sample"}


def _attach_fact(parsed, contract):
    """Keep the measurement local and bind the review suggestion to the first citation."""
    if not isinstance(parsed, dict) or parsed.get("claims") != []:
        return
    summary = parsed.get("summary")
    primary = contract["findings"][0]
    if not isinstance(summary, dict) or summary.get("finding_ids") != [primary["finding_id"]]:
        return
    text = summary.get("text")
    if (isinstance(text, str) and re.match(r"^(Check|Compare) ", text)
            and not re.search(r"\d", text) and len(text.split()) >= 6):
        summary["text"] = _fact(primary) + " " + text


def _render(payload: dict[str, Any]) -> str:
    parts = []
    summary = payload.get("summary") or {}
    if isinstance(summary, dict) and summary.get("text"):
        refs = ", ".join(summary.get("finding_ids") or [])
        parts.append(f"{summary['text']} [{refs}].")
    for claim in payload.get("claims") or []:
        if isinstance(claim, dict) and claim.get("text"):
            refs = ", ".join(claim.get("finding_ids") or [])
            parts.append(f"{claim['text']} [{refs}].")
    if payload.get("uncertainty"):
        parts.append(str(payload["uncertainty"]).strip())
    return " ".join(parts)


async def investigate_wallet(analysis: dict[str, Any]) -> dict[str, Any]:
    contract = build_wallet_evidence(analysis)
    # Keep the provider context bounded and cover different patterns before repeats.
    findings = contract["findings"]
    first = {}
    for item in findings:
        first.setdefault(item.get("code"), item)
    selected = list(first.values())
    contract["findings"] = (selected + [f for f in findings if f not in selected])[:12]
    baseline = deterministic_wallet_report(contract)
    try:
        explainer = get_explainer()
        configured = explainer._provider_configured()
    except Exception:
        explainer, configured = None, False
    provider = str(getattr(explainer, "provider", "disabled") or "disabled").lower()
    model = getattr(explainer, "model", None)
    base = {
        "provider": provider,
        "model": model,
        "ai_used": False,
        "grounded": True,
        "explanation": baseline,
        "evidence_contract": contract,
        "status": "deterministic",
        "latency_ms": 0,
    }
    if not contract.get("findings"):
        return {**base, "status": "abstained_no_supported_findings"}
    if not configured:
        return {**base, "status": "provider_not_configured"}

    review_only = provider == "groq" and model in {"openai/gpt-oss-20b", "openai/gpt-oss-120b"}
    started = time.monotonic()
    try:
        async with asyncio.timeout(14), explainer._semaphore:
            if provider == "ollama":
                raw = await explainer._call_ollama(_prompt(contract))
            elif provider == "groq":
                prompt, schema = _review_request(contract) if review_only else (_prompt(contract), _schema(contract))
                raw = await explainer._call_groq(prompt, json_mode=True, schema=schema)
            else:
                return {**base, "status": "provider_not_configured"}
    except Exception as exc:
        return {
            **base,
            "status": "provider_no_output",
            "latency_ms": int((time.monotonic() - started) * 1000),
            "grounding_report": {"grounded": False, "reasons": [f"provider_exception:{type(exc).__name__}"]},
        }

    elapsed = int((time.monotonic() - started) * 1000)
    try:
        parsed = json.loads(str(raw).strip())
    except (TypeError, ValueError, json.JSONDecodeError):
        return {
            **base, "status": "structured_parse_rejected", "latency_ms": elapsed,
            "grounding_report": {"grounded": False, "reasons": ["invalid_json"]},
        }
    reply = parsed
    if review_only:
        parsed = _review_payload(reply, contract)
    # Replace free-form caveats with a trusted statement; do not publish uncited prose.
    if isinstance(parsed, dict) and isinstance(parsed.get("uncertainty"), str) and parsed["uncertainty"].strip():
        parsed["uncertainty"] = "Only sampled records were examined. These observations cannot establish ownership, intent or fraud."
    _attach_fact(parsed, contract)
    validation = validate_wallet_payload(parsed, contract)
    if review_only and parsed and not validation.get("grounded"):
        # Discard rejected prose entirely. Retain only a permitted topic and revalidate.
        parsed = _review_payload({"topic": reply["topic"], "review_step": ""}, contract)
        parsed["uncertainty"] = "Only sampled records were examined. Ownership and intent remain unknown."
        validation = validate_wallet_payload(parsed, contract)
    if not validation.get("grounded"):
        return {
            **base, "status": "grounding_rejected", "latency_ms": elapsed,
            "grounding_report": validation,
        }
    rendered = _render(parsed).strip()
    if not rendered:
        return {**base, "status": "grounding_rejected", "latency_ms": elapsed}
    return {
        **base,
        "status": "grounded_ai",
        "ai_used": True,
        "explanation": rendered,
        "structured_payload": parsed,
        "grounding_report": validation,
        "latency_ms": elapsed,
    }
