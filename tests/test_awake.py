"""Staying awake during a ride. What the systems do with it isn't tested here,
except that `caffeinate` starts and ends with the bridge."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys

import pytest

from bridge import awake
from bridge.awake import (
    PAUSE_LIMIT_S,
    HoldByProgram,
    HoldOnWindows,
    KeepAwake,
    hold_for_this_system,
)


class _Hold:
    def __init__(self, fails=False):
        self.calls, self.fails = [], fails

    def take(self):
        self.calls.append("take")
        if self.fails:
            raise OSError("no")

    def release(self):
        self.calls.append("release")


class _Ride:
    state, now = "not_started", 0.0

    def keep(self, hold):
        return KeepAwake(hold, lambda: self.state, clock=lambda: self.now)


def test_awake_from_the_start_of_a_ride_to_its_end():
    ride, hold = _Ride(), _Hold()
    keep = ride.keep(hold)
    keep.tick()
    assert hold.calls == []
    ride.state = "riding"
    keep.tick()
    keep.tick()
    assert hold.calls == ["take"]
    ride.state, ride.now = "paused", PAUSE_LIMIT_S - 1
    keep.tick()
    assert hold.calls == ["take"]
    ride.state = "not_started"
    keep.tick()
    assert hold.calls == ["take", "release"]


def test_a_forgotten_pause_lets_it_sleep():
    ride, hold = _Ride(), _Hold()
    keep = ride.keep(hold)
    ride.state = "riding"
    keep.tick()
    ride.state, ride.now = "paused", PAUSE_LIMIT_S
    keep.tick()
    assert hold.calls == ["take", "release"]
    ride.state = "riding"
    keep.tick()
    assert hold.calls[-1] == "take"


def test_a_failure_is_no_reason_to_try_all_the_time():
    ride, hold = _Ride(), _Hold(fails=True)
    keep = ride.keep(hold)
    ride.state = "riding"
    keep.tick()
    keep.tick()
    assert hold.calls == ["take"]


async def test_lets_go_when_the_bridge_stops():
    ride, hold = _Ride(), _Hold()
    ride.state = "riding"
    task = asyncio.create_task(ride.keep(hold).run())
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert hold.calls == ["take", "release"]


def test_windows_is_asked_for_the_computer_and_the_screen():
    asked = []

    class Kernel32:
        def SetThreadExecutionState(self, flags):
            asked.append(flags)
            return 0x80000000

    hold = HoldOnWindows(Kernel32())
    hold.take()
    hold.release()
    assert asked == [0x80000003, 0x80000000]


def test_the_program_of_each_system(monkeypatch):
    monkeypatch.setattr(awake.shutil, "which", lambda name: f"/bin/{name}")
    assert hold_for_this_system("darwin", 7)._command == ["/bin/caffeinate", "-d", "-i", "-w", "7"]
    command = hold_for_this_system("linux", 7)._command
    assert command[0] == "/bin/systemd-inhibit"
    assert "--pid=7" in command
    monkeypatch.setattr(awake.shutil, "which", lambda _: None)
    assert hold_for_this_system("linux") is None


@pytest.mark.skipif(sys.platform != "darwin", reason="caffeinate is part of macOS")
def test_caffeinate_holds_and_ends_with_the_bridge():
    def held(pid):
        listed = subprocess.run(["pmset", "-g", "assertions"], capture_output=True, text=True)
        return f"pid {pid}(caffeinate)" in listed.stdout

    hold = hold_for_this_system()
    assert isinstance(hold, HoldByProgram)
    hold.take()
    pid = hold._process.pid
    try:
        for _ in range(50):
            if held(pid):
                break
            subprocess.run(["sleep", "0.1"])
        assert held(pid)
    finally:
        hold.release()
    assert not held(pid)
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)
