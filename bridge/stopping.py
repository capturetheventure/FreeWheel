"""Being told by Windows to stop.

There is no SIGTERM or SIGHUP there. Closing the console window, logging off and
shutting down are told to a function that Windows calls on a thread of its own,
and once it returns the program is ended. So it returns when the bridge has saved
the ride and let go of the trainer. Windows waits for about five seconds.

Ending the program in the Task Manager is told to nobody. The ride is recovered at
the next start; the trainer keeps its resistance until it notices that the
connection is gone.
"""

from __future__ import annotations

import sys
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager, suppress

# Ctrl+C (0) isn't here: Python makes a KeyboardInterrupt of it, as everywhere.
CTRL_BREAK = 1
_ENDS_THE_PROGRAM = {2: "window closed", 5: "logging off", 6: "shutting down"}

WAIT_S = 4.5


class ConsoleHandler:
    """What Windows calls. `stop` has to be safe to call from any thread."""

    def __init__(self, stop: Callable[[str], object]) -> None:
        self._stop = stop
        self.stopped = threading.Event()

    def __call__(self, event: int) -> bool:
        if event != CTRL_BREAK and event not in _ENDS_THE_PROGRAM:
            return False  # not ours: on to the next handler, Python's own
        with suppress(RuntimeError):  # the loop has just ended by itself
            self._stop(_ENDS_THE_PROGRAM.get(event, "Ctrl+Break"))
        if event in _ENDS_THE_PROGRAM:
            self.stopped.wait(WAIT_S)
        return True


@contextmanager
def console_events(stop: Callable[[str], object]) -> Iterator[None]:
    """Calls `stop` when Windows wants the program to end, and holds Windows off
    until the block is left. Does nothing on other systems."""
    if sys.platform != "win32":
        yield
        return
    import ctypes

    handler = ConsoleHandler(stop)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    # Kept in a variable: Windows doesn't keep it alive.
    routine = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_uint32)(handler)
    kernel32.SetConsoleCtrlHandler(routine, 1)
    try:
        yield
    finally:
        handler.stopped.set()
        kernel32.SetConsoleCtrlHandler(routine, 0)
