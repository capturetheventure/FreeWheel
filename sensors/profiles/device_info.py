"""Device Information Service (0x180A): who made the device, and its firmware.

Specs:
    [DIS] Bluetooth Device Information Service v1.1, 3.2, 3.4 and 3.6

All values are UTF-8 strings, and every one of them is optional.
"""

from __future__ import annotations

CHARACTERISTICS = {
    "model": "00002a24-0000-1000-8000-00805f9b34fb",
    "firmware": "00002a26-0000-1000-8000-00805f9b34fb",
    "software": "00002a28-0000-1000-8000-00805f9b34fb",
}


def parse(data: bytes) -> str | None:
    """None if there is nothing readable in it. Some devices pad with NULs."""
    text = data.split(b"\0")[0].decode("utf-8", errors="replace")
    return "".join(c for c in text if c.isprintable()).strip() or None
