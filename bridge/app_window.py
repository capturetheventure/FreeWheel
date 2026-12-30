"""The small window that belongs to the app: that it runs, *Open* and *Quit*.

It is a program of its own (`bridge.window_gtk` on Linux), which the app starts and
talks to through its input and output (on macOS it is the other way round, see
`bridge.window_mac`). So nothing it does can reach a ride: it may
freeze, crash, be killed, or not come up at all, and the app goes on as if there had
never been one. Nothing here waits for it.

It knows nothing about rides either. It is sent a line and the buttons to show below, and
says which one was pressed. Another system only needs its own program that can do this:

    to it    {"text": "FreeWheel is running.", "buttons": [["open", "Open"], ...]}
             The end of the input means that the app has gone, and the window goes too.
    from it  `shown`, the name of a button, `close` if the window itself was closed, which
             it leaves to the app; `failed: ...` if there can't be a window.
"""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass

import structlog

log = structlog.get_logger(__name__)

# A window that reads nothing any more has all of this waiting for it. It is frozen.
MAX_WAITING_BYTES = 64 * 1024
# What was killed is gone at once, unless the computer has other worries.
GONE_WITHIN_S = 1.0
# Nobody presses faster. One that never stops talking has to wait, and not the ride.
HEARD_EVERY_S = 0.05


@dataclass(frozen=True)
class WindowView:
    text: str
    # What it says when pressed, and what it is called. The first is the one to expect.
    buttons: tuple[tuple[str, str], ...] = ()

    def line(self) -> bytes:
        return json.dumps({"text": self.text, "buttons": self.buttons}).encode() + b"\n"


class AppWindow:
    def __init__(self, command: list[str], env: dict[str, str] | None = None) -> None:
        self._command = command
        self._env = env
        self._process: asyncio.subprocess.Process | None = None
        self._view: WindowView | None = None
        # Also once it is clear that it never will be. For another thread to wait on.
        self.settled = threading.Event()

    def show(self, view: WindowView) -> None:
        if view != self._view:
            self._view = view
            self._send(view)

    async def run(self, heard: Callable[[str], None]) -> None:
        """Until the window is gone, or this is cancelled, which takes it away."""
        try:
            self._process = await asyncio.create_subprocess_exec(
                *self._command,
                env=self._env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                # Ctrl+C in a terminal is for the app, which then takes it away itself.
                start_new_session=True,
            )
            if self._view is not None:
                self._send(self._view)
            async for line in self._process.stdout:
                self._hear(line.decode(errors="replace").strip(), heard)
                await asyncio.sleep(HEARD_EVERY_S)
            log.info("window_gone")
        except (OSError, ValueError) as e:  # can't be started; says something endless
            log.warning("window_failed", error=str(e))
        finally:
            self.settled.set()
            await self._end()

    def _hear(self, word: str, heard: Callable[[str], None]) -> None:
        if word == "shown":
            log.info("window_shown")
            self.settled.set()
        elif word.startswith("failed"):
            log.warning("window_failed", error=word)
        else:
            log.info("window_pressed", button=word[:40])
            try:
                heard(word)
            except Exception:
                log.exception("window_button_failed", button=word[:40])

    def _send(self, view: WindowView) -> None:
        if self._process is None or self._process.stdin.is_closing():
            return
        self._process.stdin.write(view.line())
        if self._process.stdin.transport.get_write_buffer_size() > MAX_WAITING_BYTES:
            log.warning("window_frozen")
            self._kill()

    def _kill(self) -> None:
        with suppress(ProcessLookupError):
            self._process.kill()

    async def _end(self) -> None:
        if self._process is None:
            return
        self._kill()
        with suppress(TimeoutError):
            async with asyncio.timeout(GONE_WITHIN_S):
                # Not `wait`: what it still had to say would keep its pipe open.
                await self._process.communicate()
