"""The app's small window on macOS, seen from the bridge; what it says and does is up to
`bridge.app_window`, as on Linux.

Only who starts whom is the other way round. A Mac app has to be a program of macOS's own
kind: it has the icon in the Dock, is told to quit, for example at logout, and is asked for
when somebody opens it again. It is also the one that macOS names when it asks for Bluetooth.
So `apps/macos/App.swift` is the app, holds the window, and starts the bridge, which
finds the window at the other end of its own input and output.

The lines are those of `bridge.app_window`, and one more:

    to it    {"alert": ["FreeWheel can't start", "Another program ..."]}

If the app is gone, killed or crashed, a ride goes on without it, as it does on Linux. Without
one, that is the end: nothing would show any more that the bridge runs.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
from collections.abc import Callable
from contextlib import suppress

import structlog

from bridge.app_window import HEARD_EVERY_S, AppWindow, WindowView

log = structlog.get_logger(__name__)

# Set by the app for the bridge it starts.
NAME = "FREEWHEEL_WINDOW"


class MacWindow(AppWindow):
    def __init__(self, heard_from: int = 0, said_to: int = 1) -> None:
        """The two are file numbers: its own input and output."""
        super().__init__([])
        self._heard_from = heard_from
        self._said_to = said_to
        # A dialog comes from another thread.
        self._lock = threading.Lock()
        os.set_blocking(said_to, False)

    async def run(self, heard: Callable[[str], None]) -> None:
        self._keep_others_out()
        loop = asyncio.get_running_loop()
        lines = asyncio.StreamReader()
        # A copy, because the end of `run` closes it.
        with os.fdopen(os.dup(self._heard_from), "rb", buffering=0) as pipe:
            transport, _ = await loop.connect_read_pipe(
                lambda: asyncio.StreamReaderProtocol(lines), pipe
            )
            try:
                async for line in lines:
                    self._hear(line.decode(errors="replace").strip(), heard)
                    await asyncio.sleep(HEARD_EVERY_S)
                log.warning("window_gone")
                heard("close")
            except (OSError, ValueError) as e:
                log.warning("window_failed", error=str(e))
            finally:
                self.settled.set()
                transport.close()

    def tell(self, title: str, text: str) -> bool:
        """Shows it in a dialog. From any thread. False if there is no window any more."""
        return self._write(json.dumps({"alert": [title, text]}).encode() + b"\n")

    def _send(self, view: WindowView) -> None:
        self._write(view.line())

    def _keep_others_out(self) -> None:
        """What anything else here prints would get between the lines, and spoil one. From now
        on it goes where errors go. Not from the start: `--help` is for the terminal."""
        with self._lock:
            if self._said_to == 1:
                sys.stdout.flush()
                self._said_to = os.dup(1)
                os.dup2(2, 1)

    def _write(self, line: bytes) -> bool:
        with self._lock:
            if self._said_to < 0:
                return False
            with suppress(OSError):  # gone, or frozen: then the pipe is full
                if os.write(self._said_to, line) == len(line):
                    return True
            log.warning("window_silent")
            self._said_to = -1  # half a line would spoil the next one
            return False
