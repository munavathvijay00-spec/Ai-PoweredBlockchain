"""FastAPI application entry point."""
import asyncio
import json
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Response, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from loguru import logger
from prometheus_client import generate_latest, REGISTRY

from src.api.routes import router
from src.api.agent_routes import router as agent_router
from src.api.event_routes import router as event_router
from src.api.wallet_routes import router as wallet_router
from src.api.coverage_routes import router as coverage_router
from src.api.graph_routes import router as graph_router
from src.api.indexed_transfer_routes import router as indexed_transfer_router
from src.api.observability_routes import router as observability_router
from src.api.explanation_routes import router as explanation_router
from src.api.ai_routes import router as ai_router
from src.api.historical_routes import router as historical_router
from src.api.deep_history_routes import router as deep_history_router
from src.api.entity_routes import router as entity_router
from src.api.evaluation_routes import router as evaluation_router
from src.api.ml_routes import router as ml_router
from src.api.readiness_routes import router as readiness_router
from src.api.forensic_routes import router as forensic_router
from src.api.investigator_routes import router as investigator_router
from src.api.flagship_routes import router as flagship_router
from src.api.browse_routes import router as browse_router
from src.api.analyst_routes import router as analyst_router
from src.api.address_routes import router as address_router
from src.api.robustness_routes import router as robustness_router
from src.api.security import AbuseProtectionMiddleware
from src.api.models import HealthResponse
from src.agents.ai_audit import ai_quality_summary, ensure_ai_audit_schema, provider_configuration, record_ai_run
from src.agents.explainer import evidence_explanation
from src.agents.structured_grounding import structured_explain_with_audit
from src.database.connection import get_db, close_db
from src.forensics.runtime_job import execute_case
from src.metrics import api_requests_total, api_request_duration_seconds, db_health_up
from src.ml.model_registry import model_status as independent_ml_status, train_and_register
from src.risk.external_benchmark import external_benchmark_summary, sync_external_benchmark
from src.risk.ofac_intelligence import refresh_ofac
from src.risk.official_entities import sync_official_entities
from src.utils.config import get_settings

TARGET_EXTERNAL_BENCHMARK = 500
FRONTEND_DIST = Path("/app/frontend_dist")

logger.remove()
logger.add(
    sys.stdout,
    level=os.getenv("LOG_LEVEL", "INFO").upper(),
    enqueue=True,
    backtrace=False,
    diagnose=False,
    format="{time:YYYY-MM-DDTHH:mm:ss.SSSZ} | {level} | {name}:{function}:{line} | {message}",
)


async def _refresh_verified_intelligence(db):
    try:
        official_count = await sync_official_entities(db)
        if official_count:
            logger.info("Verified entity refresh completed: {} first-party protocol addresses", official_count)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("First-party entity registry refresh unavailable; preserving stored rows: {}", type(exc).__name__)
    try:
        count = await asyncio.wait_for(refresh_ofac(db), timeout=45)
        if count:
            logger.info("Verified intelligence refresh completed: {} OFAC Ethereum addresses", count)
        else:
            logger.warning("Verified intelligence refresh returned no new OFAC rows; last-known-good snapshot preserved")
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Verified OFAC background refresh unavailable; preserving last-known-good snapshot: {}", type(exc).__name__)


async def _prepare_ai_and_benchmark(db):
    try:
        await ensure_ai_audit_schema(db)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("AI audit schema unavailable: {}", type(exc).__name__)
    try:
        summary = await external_benchmark_summary(db)
        if summary.get("sample_size", 0) < TARGET_EXTERNAL_BENCHMARK:
            result = await asyncio.wait_for(sync_external_benchmark(db, per_class=TARGET_EXTERNAL_BENCHMARK // 2), timeout=90)
            logger.info("External detection benchmark refreshed: {} rows from {} (target={})", result.get("rows_fetched", 0), result.get("source"), TARGET_EXTERNAL_BENCHMARK)
        else:
            logger.info("External detection benchmark already present: {} cases", summary.get("sample_size"))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("External benchmark background sync unavailable; API remains operational: {}", type(exc).__name__)


async def _verify_grounded_ai_runtime(db):
    try:
        await asyncio.sleep(2)
        await ensure_ai_audit_schema(db)
        configuration = provider_configuration()
        provider = configuration.get("provider")
        model = configuration.get("model")
        if not configuration.get("provider_configured"):
            logger.info("Grounded AI runtime verification deferred: provider not configured")
            return
        quality = await ai_quality_summary(db, provider=provider, model=model)
        if quality.get("last_grounded_at") is not None:
            logger.info("Grounded AI runtime already verified: provider={} model={} accepted_runs={}", provider, model, quality.get("grounded_ai_runs"))
            return
        row = await db.fetchrow("""
            SELECT t.hash, t.block_number, t.value::text AS value_wei, t.risk_score,
                   t.risk_factors, a_from.address AS from_address, a_to.address AS to_address
            FROM transactions t
            JOIN addresses a_from ON t.from_address_id = a_from.id
            JOIN addresses a_to ON t.to_address_id = a_to.id
            WHERE t.risk_factors IS NOT NULL
              AND jsonb_typeof(t.risk_factors) = 'array'
              AND jsonb_array_length(t.risk_factors) > 0
            ORDER BY t.risk_score DESC, t.block_number DESC
            LIMIT 1
        """)
        if not row:
            logger.warning("Grounded AI runtime verification deferred: no retained transaction with risk evidence")
            return
        factors = row["risk_factors"] or []
        if isinstance(factors, str):
            factors = json.loads(factors)
        factors = [item for item in factors if isinstance(item, dict)] if isinstance(factors, list) else []
        if not factors:
            logger.warning("Grounded AI runtime verification deferred: selected evidence row had no usable factors")
            return
        tx = {"hash": row["hash"], "block_number": row["block_number"], "value": row["value_wei"], "value_wei": row["value_wei"], "risk_score": row["risk_score"], "from_address": row["from_address"], "to_address": row["to_address"]}
        baseline = evidence_explanation(tx, factors)
        audit = await asyncio.wait_for(structured_explain_with_audit(tx, factors), timeout=45)
        await record_ai_run(db, tx_hash=row["hash"], baseline=baseline, audit=audit)
        logger.info("Grounded AI runtime verification attempt: provider={} model={} status={} ai_used={} grounded={} latency_ms={}", audit.get("provider"), audit.get("model"), audit.get("status"), audit.get("ai_used"), audit.get("grounded"), audit.get("latency_ms"))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Grounded AI runtime verification unavailable: {}", type(exc).__name__)


async def _prepare_independent_ml():
    try:
        db = await get_db()
        benchmark = await external_benchmark_summary(db)
        for _ in range(10):
            if benchmark.get("sample_size", 0) >= TARGET_EXTERNAL_BENCHMARK:
                break
            await asyncio.sleep(5)
            benchmark = await external_benchmark_summary(db)
        status = await independent_ml_status()
        model_rows = int(status.get("dataset_rows") or 0) if status.get("available") else 0
        benchmark_rows = int(benchmark.get("sample_size") or 0)
        runtime_compatible = bool(status.get("runtime_compatible"))
        if status.get("available") and runtime_compatible and model_rows >= benchmark_rows:
            test = status.get("test_metrics") or {}
            logger.info("Independent ML model current: family={} mode={} rows={} gate={} test_auc={} test_f1={} test_precision={} test_brier={}", status.get("model_family"), status.get("deployment_mode"), model_rows, status.get("production_quality_gate_passed"), test.get("roc_auc"), test.get("f1"), test.get("precision"), test.get("brier"))
            return
        if status.get("available") and not runtime_compatible:
            logger.info("Independent ML model migration required: stored_family={} expected_family={}", status.get("model_family"), status.get("expected_model_family"))
        if benchmark_rows < 100:
            logger.warning("Independent ML bootstrap deferred: only {} external cases available", benchmark_rows)
            return
        metadata = await asyncio.wait_for(train_and_register(limit=max(benchmark_rows, 500)), timeout=120)
        logger.info("Independent ML model registered/refreshed: family={} rows={} AUC={} F1={} precision={} brier={} mode={} gate={}", metadata.get("model_family"), metadata.get("dataset_rows"), (metadata.get("test_metrics") or {}).get("roc_auc"), (metadata.get("test_metrics") or {}).get("f1"), (metadata.get("test_metrics") or {}).get("precision"), (metadata.get("test_metrics") or {}).get("brier"), metadata.get("deployment_mode"), metadata.get("production_quality_gate_passed"))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Independent ML bootstrap unavailable; production rule scoring remains unchanged: {}", type(exc).__name__)


async def _run_flagship_once(db):
    case_id = os.getenv("FLAGSHIP_CASE_ID", "fbi-stake-2023-94f1").strip()
    try:
        await asyncio.sleep(3)
        await execute_case(db, case_id)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.exception("Flagship startup run failed case={} error_type={}", case_id, type(exc).__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Starting Blockchain Intelligence API")
    app.state.data_unavailable = False
    try:
        db = await get_db()
    except RuntimeError as exc:
        if str(exc) != "PostgreSQL connection failed" or not FRONTEND_DIST.exists():
            raise
        app.state.data_unavailable = True
        db_health_up.set(0)
        logger.warning("Serving static workspace only while PostgreSQL is unavailable")

        async def recover():
            while True:
                await asyncio.sleep(120)
                try:
                    recovered = await get_db()
                except RuntimeError:
                    continue
                async with _connected(app, recovered):
                    app.state.data_unavailable = False
                    await asyncio.Event().wait()

        retry = asyncio.create_task(recover())
        try:
            yield
        finally:
            retry.cancel()
            await asyncio.gather(retry, return_exceptions=True)
        return
    async with _connected(app, db):
        yield


@asynccontextmanager
async def _connected(app: FastAPI, db):
    db_health_up.set(1)
    current_settings = get_settings()
    background_tasks = [
        asyncio.create_task(_refresh_verified_intelligence(db)),
        asyncio.create_task(_prepare_ai_and_benchmark(db)),
        asyncio.create_task(_verify_grounded_ai_runtime(db)),
    ]
    if os.getenv("CHAINSCOPE_LIVE_INGESTION", "false").strip().lower() in {"1", "true", "yes"}:
        from src.ingest.loop import ingest_loop
        background_tasks.append(asyncio.create_task(ingest_loop(interval_seconds=15)))
        logger.info("Live ingestion scheduled while API instance is awake; free instances may sleep")
    if not os.getenv("CHAINSCOPE_LIVE_INGESTION", "false").strip().lower() in {"1", "true", "yes"} and os.getenv("CHAINSCOPE_DEMO_REFRESH_ON_STARTUP", "false").strip().lower() in {"1", "true", "yes"}:
        from src.ingest.demo_refresh import safe_startup_demo_refresh
        background_tasks.append(asyncio.create_task(safe_startup_demo_refresh(db)))
        logger.info("One-block demo refresh scheduled; no continuous ingestion worker")
    if current_settings.run_ml_training_on_startup:
        background_tasks.append(asyncio.create_task(_prepare_independent_ml()))
        logger.info("Independent ML startup training enabled")
    else:
        logger.info("Independent ML startup training disabled; serving process will use existing registered model only")
    if os.getenv("RUN_FLAGSHIP_ON_STARTUP", "false").strip().lower() in {"1", "true", "yes"}:
        background_tasks.append(asyncio.create_task(_run_flagship_once(db)))
        logger.info("Flagship startup execution enabled")
    logger.info("API ready")
    try:
        yield
    finally:
        logger.info("Shutting down")
        for task in background_tasks:
            if not task.done():
                task.cancel()
        for task in background_tasks:
            try:
                await task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass
        await close_db()


app = FastAPI(title="Blockchain Intelligence API", description="Evidence-grounded Ethereum intelligence", version="1.11.0", lifespan=lifespan)
settings = get_settings()
allowed_origins = [origin.strip() for origin in settings.cors_allowed_origins.split(",") if origin.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-API-Key", "Authorization", "X-Request-ID"],
)
app.add_middleware(AbuseProtectionMiddleware)


@app.middleware("http")
async def observe_http(request: Request, call_next):
    start = time.monotonic()
    status = 500
    try:
        if getattr(app.state, "data_unavailable", False) and request.url.path.startswith("/api/"):
            status = 503
            return Response(content='{"detail":"Live data unavailable. Try again shortly."}',
                            status_code=status, media_type="application/json",
                            headers={"Retry-After": "120", "Cache-Control": "no-store"})
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        elapsed = time.monotonic() - start
        route = request.scope.get("route")
        route_label = getattr(route, "path", None) or "unmatched"
        method = request.method
        api_requests_total.labels(method=method, route=route_label, status=str(status)).inc()
        api_request_duration_seconds.labels(method=method, route=route_label).observe(elapsed)
        request_id = getattr(request.state, "request_id", "unassigned")
        log = logger.bind(request_id=request_id, method=method, route=route_label, status=status)
        if status >= 500:
            log.error("HTTP request completed status={} duration_ms={:.1f}", status, elapsed * 1000)
        elif status >= 400:
            log.warning("HTTP request completed status={} duration_ms={:.1f}", status, elapsed * 1000)
        elif elapsed >= 1.0:
            log.warning("Slow HTTP request status={} duration_ms={:.1f}", status, elapsed * 1000)


for api_router in [
    router, agent_router, event_router, wallet_router, coverage_router, graph_router,
    indexed_transfer_router, observability_router, explanation_router, ai_router,
    historical_router, deep_history_router, entity_router, evaluation_router, ml_router,
    readiness_router, forensic_router, investigator_router, flagship_router, browse_router,
    analyst_router, address_router, robustness_router,
]:
    app.include_router(api_router)


@app.get("/", response_model=HealthResponse, tags=["health"])
async def root():
    current = get_settings()
    return HealthResponse(status="degraded" if getattr(app.state, "data_unavailable", False) else "operational", service="Blockchain Intelligence Platform", version="1.11.0", database=current.postgres_db, blockchain="ethereum-mainnet")


@app.get("/workspace-status", include_in_schema=False)
async def workspace_status():
    return Response(status_code=503 if getattr(app.state, "data_unavailable", False) else 204,
                    headers={"Cache-Control": "no-store"})


@app.get("/metrics", tags=["monitoring"])
async def metrics():
    return Response(content=generate_latest(REGISTRY), media_type="text/plain; version=0.0.4; charset=utf-8")


if FRONTEND_DIST.exists():
    app.mount("/app", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="chainscope_frontend")
    logger.info("Bundled ChainScope frontend mounted at /app")
else:
    logger.warning("Bundled ChainScope frontend not found; API-only mode")
