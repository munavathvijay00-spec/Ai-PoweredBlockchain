"""Protected wallet-level evidence-grounded investigation copilot."""
from __future__ import annotations

import asyncio
import re
from src.api.indexed_transfer_routes import indexed_sample
from pydantic import BaseModel, Field

from src.ml.wallet_profile import indexed_rows, prepare, profile, MIN_BLOCKS
from src.agents.wallet_questions import plan, answer
from fastapi import APIRouter, Depends, HTTPException, Query

from src.agents.wallet_investigator import investigate_wallet
from src.api.auth import Principal, require_viewer
from src.api.dependencies import get_transaction_repo
from src.database.repositories import TransactionRepository
from src.forensics.wallet_analysis import analyze_wallet

router = APIRouter(prefix="/api/wallets", tags=["grounded wallet investigator"])
ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")


_model_slots = asyncio.Semaphore(1)


async def _load(address: str, limit: int, rapid_minutes: int, repo: TransactionRepository):
    if not ADDRESS.fullmatch(address):
        raise HTTPException(status_code=422, detail="Invalid Ethereum address")
    wallet = address.lower()

    async def fetch_rows(query, *args):
        try:
            return await asyncio.wait_for(repo.db.fetch(query, *args), timeout=2)
        except Exception:
            return None

    rows = await fetch_rows(
        """SELECT evidence_key,provider_unique_id,tx_hash,category,direction,from_address,to_address,
                  asset,value_text,token_id,contract_address,block_number,
                  block_timestamp,evidence_url
           FROM wallet_transfer_evidence
           WHERE chain_id=1 AND (
               wallet_address=$1 OR from_address=$1 OR to_address=$1
           )
           ORDER BY block_number DESC NULLS LAST, block_timestamp DESC NULLS LAST, tx_hash, evidence_key
           LIMIT $2""",
        wallet, limit + 1,
    )
    provider_failed = False
    source = "provider_cache"
    more = False
    clean, quality = prepare(wallet, (rows or [])[:limit])
    if rows and quality["invalid"] == quality["scanned"]:
        rows = []
    sample = {}
    if not rows or len(clean) < min(100, limit):
        try:
            sample = await asyncio.wait_for(indexed_sample(wallet), timeout=8)
        except (HTTPException, asyncio.TimeoutError):
            provider_failed = True
            sample = {}
        if sample.get("transfers"):
            candidate = indexed_rows(sample["transfers"])
            valid, stats = prepare(wallet, candidate[:limit])
            if stats["invalid"] == stats["scanned"]:
                provider_failed = True
            elif not rows or len(valid) >= len(clean):
                rows, clean, quality = candidate, valid, stats
                source = "indexed_provider"
                quality["direction_pages"] = sample.get("direction_pages", {})
                quality["interruptions"] = sample.get("interruptions", {})
                quality["pages_loaded"] = sample.get("pages_loaded", 1)
                quality["history_interrupted"] = sample.get("history_interrupted", False)
                more = bool(sample.get("incoming_next_page_key") or sample.get("outgoing_next_page_key"))
    if not rows:
        # Keep windows separate: do not count one event twice across providers.
        rows = await fetch_rows(
            """SELECT t.hash AS tx_hash, t.hash AS evidence_key, 'external' AS category,
                      a.address AS from_address, b.address AS to_address,
                      'ETH' AS asset, t.block_number, t.timestamp AS block_timestamp
               FROM transactions t
               JOIN addresses a ON t.from_address_id=a.id
               JOIN addresses b ON t.to_address_id=b.id
               WHERE (a.address=$1 OR b.address=$1) AND t.status='succeeded' AND t.value>0
               ORDER BY t.block_number DESC, t.id DESC LIMIT $2""", wallet, limit+1
        )
        if rows is None or (provider_failed and not rows):
            raise HTTPException(status_code=503, detail="Wallet evidence unavailable. Please retry.")
        source = "retained_native"
        more = False
        clean, quality = prepare(wallet, rows[:limit])
    blocks = [r["block_number"] for r in clean if r.get("block_number")]
    if blocks:
        quality["block_range"] = [min(blocks), max(blocks)]
    quality["provider_failed"] = provider_failed
    quality["source"] = source
    quality["truncated"] = more or len(rows) > limit
    analysis = analyze_wallet(wallet, clean, rapid_minutes=rapid_minutes)
    return wallet, clean, quality, analysis


async def _model(wallet, clean):
    async with _model_slots:
        try:
            return await asyncio.to_thread(profile, wallet, clean)
        except Exception:
            return {"status": "model_unavailable", "minimum_blocks": MIN_BLOCKS,
                    "active_blocks": len({r["block_number"] for r in clean if r.get("block_number")})}


_pending = {}


async def _investigate(address: str, limit: int, rapid_minutes: int, repo: TransactionRepository):
    """Share identical overlapping reads on this loop. Never cache completed reports."""
    if not ADDRESS.fullmatch(address):
        raise HTTPException(status_code=422, detail="Invalid Ethereum address")
    key = (asyncio.get_running_loop(), id(repo.db), address.lower(), limit, rapid_minutes)
    task = _pending.get(key)
    if task is None or task.done():
        task = asyncio.create_task(_run_investigation(address, limit, rapid_minutes, repo))
        _pending[key] = task

        def release(done):
            if _pending.get(key) is done:
                _pending.pop(key, None)
            if not done.cancelled():
                done.exception()  # All clients may have disconnected.

        task.add_done_callback(release)
    return await asyncio.shield(task)


async def _run_investigation(address: str, limit: int, rapid_minutes: int, repo: TransactionRepository):
    wallet, clean, quality, analysis = await _load(address, limit, rapid_minutes, repo)
    analysis["quality"] = quality
    if quality.get("history_interrupted"):
        result = await investigate_wallet(analysis)
        analysis["behavior"] = dict(status="incomplete_history", minimum_blocks=MIN_BLOCKS,
                                    active_blocks=len({r["block_number"] for r in clean if r.get("block_number")}))
    else:
        result, analysis["behavior"] = await asyncio.gather(investigate_wallet(analysis), _model(wallet, clean))
    contract = result.get("evidence_contract") or {}
    finding_index = {item.get("finding_id"): item for item in contract.get("findings") or [] if item.get("finding_id")}
    citations = {
        finding_id: {
            "title": finding.get("title"),
            "transaction_hashes": finding.get("transaction_hashes") or [],
            "evidence_urls": [f"https://etherscan.io/tx/{tx_hash}" for tx_hash in finding.get("transaction_hashes") or []],
        }
        for finding_id, finding in finding_index.items()
    }
    return wallet, analysis, result, citations


@router.post("/{address}/ai-investigation")
async def wallet_ai_investigation(
    address: str,
    limit: int = Query(1500, ge=50, le=5000),
    rapid_minutes: int = Query(30, ge=1, le=1440),
    _principal: Principal = Depends(require_viewer),
    repo: TransactionRepository = Depends(get_transaction_repo),
):
    wallet, analysis, result, citations = await _investigate(address, limit, rapid_minutes, repo)
    return {
        "address": wallet,
        "analysis_scope": "sampled evidence only",
        "forensic_finding_count": analysis.get("finding_count", 0),
        "investigation": result,
        "citations": citations,
        "warning": "Every accepted AI statement must cite deterministic finding IDs. Rejected model output falls back to deterministic text.",
    }


@router.post("/{address}/copilot")
async def investigation_copilot(
    address: str,
    limit: int = Query(1500, ge=50, le=5000),
    rapid_minutes: int = Query(30, ge=1, le=1440),
    _principal: Principal = Depends(require_viewer),
    repo: TransactionRepository = Depends(get_transaction_repo),
):
    """Return claim-level grounded investigation output plus directly resolvable evidence citations."""
    wallet, analysis, result, citations = await _investigate(address, limit, rapid_minutes, repo)
    payload = result.get("structured_payload") or {}
    claims = []
    summary = payload.get("summary") if isinstance(payload, dict) else None
    if isinstance(summary, dict) and summary.get("text"):
        claims.append({"kind": "summary", "text": summary["text"], "finding_ids": summary.get("finding_ids") or []})
    for claim in payload.get("claims") or [] if isinstance(payload, dict) else []:
        if isinstance(claim, dict) and claim.get("text"):
            claims.append({"kind": "claim", "text": claim["text"], "finding_ids": claim.get("finding_ids") or []})
    if not claims:
        for finding in (result.get("evidence_contract") or {}).get("findings") or []:
            claims.append({
                "kind": "deterministic_finding",
                "text": f"{finding.get('title')}: {finding.get('explanation')}",
                "finding_ids": [finding.get("finding_id")],
            })
    for claim in claims:
        claim["citations"] = [citations[fid] for fid in claim.get("finding_ids") or [] if fid in citations]
    return {
        "address": wallet,
        "mode": result.get("status"),
        "quality": analysis.get("quality"),
        "behavior": analysis.get("behavior"),
        "provider": result.get("provider") if result.get("ai_used") else None,
        "model": result.get("model") if result.get("ai_used") else None,
        "latency_ms": result.get("latency_ms"),
        "ai_used": bool(result.get("ai_used")),
        "grounded": bool(result.get("grounded")),
        "claims": claims,
        "uncertainty": payload.get("uncertainty") or "Output is limited to sampled evidence and deterministic findings.",
        "evidence_contract": result.get("evidence_contract"),
        "coverage": {"records_examined": analysis.get("record_count", 0), "full_chain_completeness_claimed": False},
    }


class WalletQuestion(BaseModel):
    question: str = Field(min_length=2, max_length=300)
    previous: str = Field(default="", max_length=24)
    use_provider: bool = False


@router.post("/{address}/question")
async def wallet_question(
    address: str,
    body: WalletQuestion,
    _principal: Principal = Depends(require_viewer),
    repo: TransactionRepository = Depends(get_transaction_repo),
):
    wallet, clean, quality, analysis = await _load(address, 1500, 30, repo)
    task, mode = await plan(body.question, body.previous, body.use_provider)
    model = await _model(wallet, clean) if task == "activity" else {}
    return {**answer(task, wallet, clean, analysis, quality, model), "mode": mode,
            "quality": quality, "scope": "Latest wallet sample, independent of graph filters"}
