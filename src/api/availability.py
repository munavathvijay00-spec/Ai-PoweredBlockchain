"""Per-process database readiness and bounded, single-entry cache."""
import asyncio
import logging
import time

log = logging.getLogger(__name__)


class Snapshot:
    def __init__(self, ttl=30):
        self.ttl = ttl
        self.until = 0
        self.lock = asyncio.Lock()
        self.value = None

    async def read(self, load):
        async with self.lock:
            if time.monotonic() >= self.until:
                self.value = await load()
                self.until = time.monotonic() + self.ttl
            return self.value


async def supervise(connect, start, publish, demand, *, interval=30, initial=5):
    """Probe on startup, after failures and on demand. Avoid idle keepalives."""
    delay = initial
    jobs = None
    try:
        while True:
            try:
                async with asyncio.timeout(15):
                    db = await connect()
                    if await db.fetchval("SELECT 1") != 1:
                        raise ConnectionError("Database probe failed")
            except Exception as exc:
                publish(False)
                log.warning("Database unavailable (%s), retrying in %ss",
                            type(exc).__name__, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 300)
                continue
            if jobs is None:
                jobs = start(db)
            publish(True)
            delay = initial
            demand.clear()
            await demand.wait()
            await asyncio.sleep(interval)
    finally:
        publish(False)
        jobs = jobs or []
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
