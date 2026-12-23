# Running ChainScope during a database outage

Set Render's HTTP health check to /live. It only checks the process.
The root reports degraded until the first successful database probe.
/ready and registered API routers return 503 with Retry-After while offline.
Static files under /app, /metrics and the synthetic /demo/stats remain independent.
The frontend does not switch to synthetic data automatically.

Each process retries failed probes after 5, 10, 20 seconds and so on up to
five minutes. Healthy processes recheck after API demand, with a 30-second
delay to avoid idle keepalives. Readiness reflects the last probe.
A query may fail before an outage is detected. Jobs start once on the first
successful probe. Check worker logs separately if a running job exits.

## Free plan settings

- Set CHAINSCOPE_STARTUP_ENRICHMENT=false to skip startup intelligence sync,
  benchmark preparation and AI verification. This can leave intelligence stale.
- Leave CHAINSCOPE_LIVE_INGESTION=false for an on-demand demo. When enabled,
  CHAINSCOPE_INGEST_INTERVAL_SECONDS defaults to 60 (minimum 15).
  Set it to 15 to restore the previous cadence. Check ingestion lag.
  A separate ingestion worker has its own configuration.
- Keep CHAINSCOPE_DEMO_REFRESH_ON_STARTUP and RUN_FLAGSHIP_ON_STARTUP disabled
  when minimizing traffic. Dashboard /api/stats may lag by 30 seconds per process.

Use Neon Usage for actual public network transfer. Review at 75% and pause
nonessential refresh jobs before exhaustion. The database health gauge
measures availability only. SQLSTATE 53000 can indicate exhausted resources.
Confirm the quota in Neon before changing plans. Restarting Render cannot
reset the allowance.

## Verification

In staging, start with PostgreSQL offline. Check /live returns 200, /ready
and /api/stats return 503 and /demo/stats reports live=false. Restore PostgreSQL
and wait for a successful retry. Check /ready and authenticated /api/stats
return 200 and verify the ingestion checkpoint before enabling workers.
