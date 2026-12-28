"""What only FreeWheel as an app needs from the bridge: there is no terminal.

So the page is told what is wrong with this computer and where the log is, and it can
quit the program (`app.*` in the protocol). `bridge.app` starts it all.

Only windows of the app's own page take part. Other pages of this computer and other
programs may connect to the bridge as well, but it isn't theirs to end.

A closed tab says nothing about the program behind it. So there is a small window as well
(`bridge.app_window`), which can do the same as the page: open it, and quit. And
the app quits by itself when nobody is there:

- without a ride, two minutes after the last page has gone. A page that has been asked for
  gets ten to come up;
- with one, after a quarter of an hour in which nobody pedalled either. The ride is saved.

This is for the app only. A bridge from a terminal ends with that.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

import structlog
from websockets.asyncio.server import ServerConnection, broadcast

from bridge.app_window import AppWindow, WindowView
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
LOOK_S = 1.0

# Forgotten in the background, the app would keep the trainer connected, and other
# apps from it. Long enough for a page that is loaded again.
PAGE_GONE_S = 2 * 60
# A slow computer, or a browser that wants to know something first.
PAGE_COMES_S = 10 * 60
# A ride that nobody rides: longer than any rest, and than a call at the door.
RIDE_FORGOTTEN_S = 15 * 60
# The window says so this long before. Not for a page that is loaded again.
WARN_S = PAGE_GONE_S - 5

# The buttons change under the pointer: where *Quit* was, *Save ride and quit* is a moment
# later. The second half of a double click there is no answer to the question.
READ_WITHIN_S = 0.8
# And on *Open* it asks for no second page.
OPENS_WITHIN_S = 2.0

_OPEN, _QUIT = ("open", "Open"), ("quit", "Quit")
_KEEP, _SAVE = ("keep", "Keep riding"), ("save", "Save ride and quit")


@dataclass(frozen=True)
class App:
    version: str
    log_file: Path | None = None
    # Says what is wrong with this computer's Bluetooth. None: nobody can tell.
    check: Check | None = None
    window: AppWindow | None = None
    # Brings the page up in the browser. Returns at once.
    open_page: Callable[[], None] = lambda: None
    # Set once it is to end. Here, so that whoever runs the bridge sees it too.
    quitting: asyncio.Event = field(default_factory=asyncio.Event)


class AppDesk:
    def __init__(
        self,
        app: App,
        port: int,
        ride: Callable[[], SessionState],
        pedalling: Callable[[], bool] = lambda: False,
        *,
        clock_ms: Callable[[], int],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._app = app
        self._origins = {f"http://{host}:{port}" for host in ("127.0.0.1", "localhost", "[::1]")}
        self._ride = ride
        self._pedalling = pedalling
        self._clock_ms = clock_ms
        self._clock = clock
        self._windows: set[ServerConnection] = set()
        # All pages, also those that aren't ours: somebody may be riding with one.
        self._pages: set[ServerConnection] = set()
        self._busy_at = clock()
        self._page_comes = True
        self._asked_at: float | None = None  # by the window, whether to end the ride
        self._opened_at = -OPENS_WITHIN_S
        self._problem: AppProblemData | None = None
        self._closing = False
        self.quitting = app.quitting

    def welcome(self, ws: ServerConnection) -> None:
        origin = ws.request.headers.get("Origin")
        if origin is not None:
            self._pages.add(ws)
            self._page_comes = False
        if origin in self._origins:
            self._windows.add(ws)
            broadcast({ws}, self._envelope())

    def leave(self, ws: ServerConnection) -> None:
        self._windows.discard(ws)
        if ws in self._pages:
            self._pages.discard(ws)
            self._busy_at = self._clock()

    def page_asked_for(self) -> None:
        """By a browser, by a second start of the app, or in the small window."""
        self._page_comes = not self._pages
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
            self._stop("the page")

    def remote_pressed(self) -> None:
        """Somebody is there, without a page. A remote that is only connected says
        nothing: BikeControl stays connected on a phone that nobody has in their hands."""
        self._busy_at = self._clock()

    def closing(self) -> None:
        """The last word to the page, once the ride is saved."""
        self._closing = True
        broadcast(self._windows, self._envelope())
        self._tell_window()

    def window_says(self, word: str) -> None:
        if self.quitting.is_set():
            return
        now = self._clock()
        if word == "open":
            self.page_asked_for()
            if now - self._opened_at >= OPENS_WITHIN_S:
                self._opened_at = now
                self._app.open_page()
        elif word in ("quit", "close", "save"):
            asked = self._asked_at is not None and now - self._asked_at >= READ_WITHIN_S
            if self._ride() == "not_started" or (word == "save" and asked):
                self._stop("the window")
            else:
                self._busy_at = now
                if self._asked_at is None:
                    self._asked_at = now
        elif word == "keep":
            self._asked_at = None
            self._busy_at = now
        self._tell_window()

    async def run(self) -> None:
        await asyncio.gather(self._watch_the_computer(), self._watch_for_people())

    async def _watch_the_computer(self) -> None:
        while True:
            try:
                await self._look_for_problems()
            except Exception:
                log.exception("app_check_failed")
            await asyncio.sleep(CHECK_S)

    async def _watch_for_people(self) -> None:
        while True:
            try:
                self.look()
            except Exception:
                log.exception("app_look_failed")
            await asyncio.sleep(LOOK_S)

    def look(self) -> None:
        """Whether anybody is there, and what the window says about it."""
        riding = self._ride() != "not_started"
        if self._pages or (riding and self._pedalling()):
            self._busy_at = self._clock()
        if not riding:
            self._asked_at = None
        if self._left_s() <= 0:
            self._stop("nobody has ridden" if riding else "nobody has been here")
        self._tell_window()

    def _left_s(self) -> float:
        """Until it quits by itself."""
        if self._ride() != "not_started":
            limit_s = RIDE_FORGOTTEN_S
        else:
            limit_s = PAGE_COMES_S if self._page_comes else PAGE_GONE_S
        return self._busy_at + limit_s - self._clock()

    def _stop(self, by: str) -> None:
        if not self.quitting.is_set():
            log.info("stopping", by=by)
            self.quitting.set()

    def _tell_window(self) -> None:
        if self._app.window is not None:
            self._app.window.show(self._view())

    def _view(self) -> WindowView:
        if self._closing or self.quitting.is_set():
            return WindowView("FreeWheel is closing.")
        riding = self._ride() != "not_started"
        if self._asked_at is not None:
            return WindowView("A ride is on. Save it and quit?", (_KEEP, _SAVE))
        left_s = self._left_s()
        if left_s > WARN_S:
            text = "FreeWheel is running. A ride is on." if riding else "FreeWheel is running."
        else:
            when = "in a minute" if left_s <= 60 else "in 2 minutes"
            text = (
                f"Nobody is riding. FreeWheel saves the ride and quits {when}."
                if riding
                else f"No page is open. FreeWheel quits {when}."
            )
        return WindowView(text, (_OPEN, _QUIT))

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
