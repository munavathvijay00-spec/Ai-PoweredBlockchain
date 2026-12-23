import asyncio
import unittest
from unittest.mock import AsyncMock, Mock

from src.api.availability import Snapshot, supervise


class AvailabilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_cache_coalesces_and_expires(self):
        cache = Snapshot()
        load = AsyncMock(side_effect=[1, 2])
        self.assertEqual(await asyncio.gather(*(cache.read(load) for _ in range(10))), [1]*10)
        cache.until = 0
        self.assertEqual(await cache.read(load), 2)
        self.assertEqual(load.await_count, 2)

    async def test_failure_is_not_cached(self):
        load = AsyncMock(side_effect=[ValueError(), 42])
        cache = Snapshot()
        with self.assertRaises(ValueError):
            await cache.read(load)
        self.assertEqual(await cache.read(load), 42)

    async def test_startup_outage_recovery_and_shutdown(self):
        db = AsyncMock()
        db.fetchval.side_effect = [1, ConnectionError(), 1]
        connect = AsyncMock(side_effect=[ConnectionError(), db, db, db])
        demand = asyncio.Event()
        states = asyncio.Queue()
        job = asyncio.create_task(asyncio.sleep(60))
        start = Mock(return_value=[job])
        monitor = asyncio.create_task(supervise(connect, start, states.put_nowait,
                                                demand, interval=0, initial=0))
        try:
            for expected in [False, True, False, True]:
                self.assertEqual(await asyncio.wait_for(states.get(), 1), expected)
                if expected and connect.await_count == 2:
                    demand.set()
            start.assert_called_once_with(db)
        finally:
            monitor.cancel()
            await asyncio.gather(monitor, return_exceptions=True)
        self.assertTrue(job.cancelled())
