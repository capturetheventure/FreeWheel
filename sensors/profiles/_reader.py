"""Bounds-checked little-endian field reader shared by the profile parsers.

Every profile is "flags, then a run of optional fixed-width fields". Slicing
`bytes` directly is dangerous for that shape: `data[4:6]` on a 5-byte payload
quietly returns one byte, and `int.from_bytes` happily turns it into a wrong
number. A truncated notification would then surface as plausible-looking
garbage (usually zeros) instead of an error.

`PayloadReader` makes truncation loud: asking for bytes the payload doesn't
have raises `ValueError`, which `sensors.ble.stream` logs as `parse_error` and
drops.
"""

from __future__ import annotations


class PayloadReader:
    def __init__(self, data: bytes, what: str) -> None:
        self._data = data
        self._what = what
        self._offset = 0

    @property
    def remaining(self) -> int:
        return len(self._data) - self._offset

    def uint(self, size: int) -> int:
        return int.from_bytes(self._take(size), "little")

    def sint(self, size: int) -> int:
        return int.from_bytes(self._take(size), "little", signed=True)

    def skip(self, size: int) -> None:
        self._take(size)

    def _take(self, size: int) -> bytes:
        end = self._offset + size
        if end > len(self._data):
            raise ValueError(
                f"{self._what} payload truncated: flags imply at least {end} bytes, "
                f"got {len(self._data)}"
            )
        chunk = self._data[self._offset : end]
        self._offset = end
        return chunk
