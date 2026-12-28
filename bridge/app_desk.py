"""What only FreeWheel as an app needs from the bridge: there is no terminal.

So the page is told what is wrong with this computer and where the log is, and it can
quit the program (`app.*` in the protocol). `bridge.app` starts it all.

Only windows of the app's own page take part. Other pages of this computer and other
programs may connect to the bridge as well, but it isn't theirs to end.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

import structlog
from websockets.asyncio.server import ServerConnection, broadcast

from bridge.bluetooth_check import Check
from bridge.messages import (
    AppProblemData,
    AppQuitMsg,
    AppStateData,
    AppStateMsg,
    ErrorData,
    ErrorMsg,
)
from bridge.session import SessionState

log = structlog.get_logger(__name__)

CHECK_S = 5.0
# Forgotten in the background, the app would keep the trainer connected, and other
# apps from it. Long enough for a browser that puts its hidden tabs to sleep.
IDLE_LIMIT_S = 30 * 60


@dataclass(frozen=True)
class App:
    version: str
    log_file: Path | None = None
    # Says what is wrong with this computer's Bluetooth. None: nobody can tell.
    check: Check | None = None
    # Set once it is to end. Here, so that whoever runs the bridge sees it too.
    quitting: asyncio.Event = field(default_factory=asyncio.Event)


class AppDesk:
    def __init__(
        self,
        app: App,
        port: int,
        ride: Callable[[], SessionState],
        *,
        clock_ms: Callable[[], int],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._app = app
        self._origins = {f"http://{host}:{port}" for host in ("127.0.0.1", "localhost", "[::1]")}
        self._ride = ride
        self._clock_ms = clock_ms
        self._clock = clock
        self._windows: set[ServerConnection] = set()
        self._busy_at = clock()
        self._problem: AppProblemData | None = None
        self._closing = False
        self.quitting = app.quitting

    def welcome(self, ws: ServerConnection) -> None:
        if ws.request.headers.get("Origin") in self._origins:
            self._windows.add(ws)
            broadcast({ws}, self._envelope())

    def leave(self, ws: ServerConnection) -> None:
        self._windows.discard(ws)
        self._busy_at = self._clock()

    async def quit(
        self, msg: AppQuitMsg, ws: ServerConnection, reply: Callable[[str], Awaitable[None]]
    ) -> None:
        if ws not in self._windows:
            log.warning("quit_refused", origin=ws.request.headers.get("Origin"))
            await reply(self._refusal("Only FreeWheel's own page can quit it."))
        elif self._ride() != "not_started" and not msg.data.end_ride:
            # It may have been started in another window a moment ago.
            await reply(self._refusal("A ride is on."))
        else:
            log.info("stopping", by="the page")
            self.quitting.set()

    def remote_pressed(self) -> None:
        """Somebody is there, without a page. A remote that is only connected says
        nothing: BikeControl stays connected on a phone that nobody has in their hands."""
        self._busy_at = self._clock()

    def closing(self) -> None:
        """The last word to the page, once the ride is saved."""
        self._closing = True
        broadcast(self._windows, self._envelope())

    async def run(self) -> None:
        while True:
            try:
                await self._look_for_problems()
            except Exception:
                log.exception("app_check_failed")
            self.stop_if_forgotten()
            await asyncio.sleep(CHECK_S)

    def stop_if_forgotten(self) -> None:
        now = self._clock()
        if self._windows or self._ride() != "not_started":
            self._busy_at = now
        elif now - self._busy_at >= IDLE_LIMIT_S:
            log.info("stopping", by="nobody has been here", minutes=IDLE_LIMIT_S // 60)
            self.quitting.set()

    async def _look_for_problems(self) -> None:
        # During a ride the devices speak for themselves.
        if self._app.check is None or self._ride() != "not_started":
            return
        problem = await self._app.check()
        if problem == self._problem:
            return
        self._problem = problem
        if problem is None:
            log.info("bluetooth_ready")
        else:
            log.warning("bluetooth_problem", reason=problem.reason, message=problem.message)
        broadcast(self._windows, self._envelope())

    def _envelope(self) -> str:
        data = AppStateData(
            version=self._app.version,
            log_file=None if self._app.log_file is None else str(self._app.log_file),
            problem=self._problem,
            closing=self._closing,
        )
        return AppStateMsg(type="app.state", v=1, ts=self._clock_ms(), data=data).model_dump_json()

    def _refusal(self, why: str) -> str:
        data = ErrorData(code="not_ready", message=why, ref_type="app.quit")
        return ErrorMsg(type="error", v=1, ts=self._clock_ms(), data=data).model_dump_json()
