"""The app's log. There is no terminal, so it is a file that a report can carry along.

It takes the place of `sys.stderr`, for everything that would have been said there.
"""

from __future__ import annotations

import io
import os
import sys
import threading
from pathlib import Path
from typing import TextIO

MAX_BYTES = 2_000_000


def default_log_path(platform: str = sys.platform) -> Path:
    """Where each system keeps what programs have to say."""
    home = Path.home()
    if platform == "darwin":
        return home / "Library" / "Logs" / "FreeWheel" / "freewheel.log"
    if platform == "win32":
        local = os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local"
        return Path(local) / "FreeWheel" / "freewheel.log"
    # XDG: a relative path doesn't count.
    state = Path(os.environ.get("XDG_STATE_HOME") or "")
    if not state.is_absolute():
        state = home / ".local" / "state"
    return state / "freewheel" / "freewheel.log"


class LogFile(io.TextIOBase):
    """At most `max_bytes`, and as much again in `NAME.old`. With a `terminal` it is
    said there as well."""

    encoding = "utf-8"

    def __init__(
        self, path: Path, terminal: TextIO | None = None, *, max_bytes: int = MAX_BYTES
    ) -> None:
        """Raises OSError."""
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._terminal = terminal
        self._max_bytes = max_bytes
        # Readings come from other threads on some systems.
        self._lock = threading.Lock()
        self._open()

    def _open(self) -> None:
        # The same line ends everywhere: what is written is what is counted.
        self._file = self.path.open(
            "a", encoding=self.encoding, errors="backslashreplace", newline="\n"
        )
        self._size = self.path.stat().st_size

    def write(self, text: str) -> int:
        with self._lock:
            if self._terminal is not None:
                try:
                    self._terminal.write(text)
                except (OSError, ValueError):  # its window has been closed
                    self._terminal = None
            try:
                if self._size >= self._max_bytes and text.strip():
                    self._file.close()
                    self.path.replace(self.path.with_name(self.path.name + ".old"))
                    self._open()
                self._file.write(text)
                self._file.flush()
                self._size += len(text.encode(self.encoding, "backslashreplace"))
            except (OSError, ValueError):
                pass  # a full disk: riding is more important than writing about it
        return len(text)

    def writable(self) -> bool:
        return True

    def fileno(self) -> int:
        """The terminal's, or none: the file is nobody else's to write to."""
        if self._terminal is None:
            raise io.UnsupportedOperation("fileno")
        return self._terminal.fileno()
