"""A bridge that runs as an app, for `test_app.py` and `test_app_window.py`."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

import websockets

from bridge import server
from bridge.app import AppPage
from bridge.app_desk import App
from sensors.sim import SimulatedRider
from tests.test_server import _free_port, _msg, _next_of_type, _wait_until_listening

START = _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5})


@asynccontextmanager
async def running(tmp_path, page_dir, app: App | None, port=None):
    port = port or _free_port()
    task = asyncio.create_task(
        server._run_bridge(
            [],
            "127.0.0.1",
            port,
            simulated_rider=SimulatedRider(1),
            rides_dir=tmp_path / "rides",
            page=AppPage(
                page_dir,
                "1.2.3",
                open_browser=False,
                closing=app.quitting.is_set if app else lambda: False,
            ),
            app=app,
        )
    )
    await _wait_until_listening(f"ws://127.0.0.1:{port}")
    try:
        yield port, task
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def window(port: int, host: str = "127.0.0.1"):
    return websockets.connect(f"ws://127.0.0.1:{port}", origin=f"http://{host}:{port}")


async def state_of(ws) -> dict:
    return (await _next_of_type(ws, "app.state"))["data"]
