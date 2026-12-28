"""Keeps the computer and its screen awake while a ride is on.

Nobody touches the mouse or the keyboard for an hour, and a computer that falls
asleep takes the ride with it. Each system has its own way:

- macOS: `caffeinate`, which is part of it.
- Windows: a call that says this program needs the computer and the screen.
- Linux: `systemd-inhibit`, where there is one. It keeps the computer awake. Many
  desktops turn off the screen by a clock of their own, which it doesn't stop.

None of them outlives the bridge, however that ends, and none changes a setting.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from typing import Protocol

import structlog

from bridge.session import SessionState

log = structlog.get_logger(__name__)

CHECK_S = 2.0
# A ride left in a pause doesn't keep the computer on all night.
PAUSE_LIMIT_S = 30 * 60


class Hold(Protocol):
    """What keeps this computer awake between `take` and `release`."""

    def take(self) -> None: ...

    def release(self) -> None: ...


class HoldByProgram:
    """A program that keeps the computer awake for as long as it runs."""

    def __init__(self, command: list[str]) -> None:
        self._command = command
        self._process: subprocess.Popen | None = None

    def take(self) -> None:
        self._process = subprocess.Popen(
            self._command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    def release(self) -> None:
        if self._process is not None:
            self._process.terminate()
            self._process.wait(timeout=2)
            self._process = None


class HoldOnWindows:
    """The request belongs to the thread that makes it, the bridge's only one."""

    _CONTINUOUS = 0x80000000
    _SYSTEM_REQUIRED = 0x00000001
    _DISPLAY_REQUIRED = 0x00000002

    def __init__(self, kernel32) -> None:
        self._set = kernel32.SetThreadExecutionState

    def take(self) -> None:
        if not self._set(self._CONTINUOUS | self._SYSTEM_REQUIRED | self._DISPLAY_REQUIRED):
            raise OSError("SetThreadExecutionState refused")

    def release(self) -> None:
        self._set(self._CONTINUOUS)


def hold_for_this_system(platform: str = sys.platform, pid: int | None = None) -> Hold | None:
    pid = pid or os.getpid()
    if platform == "darwin" and (caffeinate := shutil.which("caffeinate")):
        return HoldByProgram([caffeinate, "-d", "-i", "-w", str(pid)])
    if platform == "win32":
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.SetThreadExecutionState.argtypes = [ctypes.c_uint32]
        kernel32.SetThreadExecutionState.restype = ctypes.c_uint32
        return HoldOnWindows(kernel32)
    inhibit, tail = shutil.which("systemd-inhibit"), shutil.which("tail")
    if platform == "linux" and inhibit and tail:
        why = ["--what=idle:sleep", "--who=FreeWheel", "--why=A ride is on"]
        return HoldByProgram([inhibit, *why, tail, f"--pid={pid}", "-f", "/dev/null"])
    return None


class KeepAwake:
    def __init__(
        self,
        hold: Hold,
        ride: Callable[[], SessionState],
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._hold = hold
        self._ride = ride
        self._clock = clock
        self._rode_at = -float("inf")
        self._held = False

    def tick(self) -> None:
        ride, now = self._ride(), self._clock()
        if ride == "riding":
            self._rode_at = now
        self._want(ride != "not_started" and now - self._rode_at < PAUSE_LIMIT_S)

    async def run(self) -> None:
        try:
            while True:
                self.tick()
                await asyncio.sleep(CHECK_S)
        finally:
            self._want(False)

    def _want(self, wanted: bool) -> None:
        if wanted == self._held:
            return
        self._held = wanted  # also if it fails: said once, not every two seconds
        try:
            if wanted:
                self._hold.take()
            else:
                self._hold.release()
        except (OSError, subprocess.SubprocessError) as e:
            log.warning("keep_awake_failed", error=str(e))
        else:
            log.info("keeping_awake" if wanted else "may_sleep_again")
