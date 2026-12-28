"""What Windows says when it wants the bridge to end. Windows itself isn't here;
`TestBridgeProcess` in `test_server` sends a real Ctrl+Break where it is."""

from __future__ import annotations

import asyncio
import threading

import pytest

from bridge import stopping
from bridge.stopping import CTRL_BREAK, ConsoleHandler


@pytest.mark.parametrize("event", [2, 5, 6])
async def test_windows_waits_until_the_bridge_has_stopped(event):
    loop, told = asyncio.get_running_loop(), asyncio.Event()
    handler = ConsoleHandler(lambda _why: loop.call_soon_threadsafe(told.set))
    answers = []
    thread = threading.Thread(target=lambda: answers.append(handler(event)))
    thread.start()
    await asyncio.wait_for(told.wait(), 5)
    await asyncio.sleep(0.05)  # saves the ride, lets go of the trainer
    assert answers == []
    handler.stopped.set()
    await asyncio.to_thread(thread.join)
    assert answers == [True]


def test_does_not_wait_forever(monkeypatch):
    monkeypatch.setattr(stopping, "WAIT_S", 0.01)
    assert ConsoleHandler(lambda _: None)(2) is True


def test_ctrl_break_stops_and_ctrl_c_is_left_to_python():
    why = []
    handler = ConsoleHandler(why.append)
    assert handler(0) is False
    assert why == []
    assert handler(CTRL_BREAK) is True
    assert why == ["Ctrl+Break"]


def test_too_late_is_no_error():
    def closed(_why):
        raise RuntimeError("Event loop is closed")

    assert ConsoleHandler(closed)(CTRL_BREAK) is True
