"""Finding a characteristic on a connected device.

Usually there is one of each kind, and its UUID says which. But a device may offer
the same service twice (a trainer with a second set for another protocol, a sensor
that combines two), and bleak then refuses the UUID as ambiguous. Any of them will
do for us, so take the first.
"""

from __future__ import annotations

from typing import Any

from bleak.exc import BleakError


def find(client: Any, uuid: str) -> Any | None:
    """What to pass to bleak for the characteristic `uuid`; None if there is none."""
    try:
        return None if client.services.get_characteristic(uuid) is None else uuid
    except BleakError:
        same = [c for c in client.services.characteristics.values() if c.uuid == uuid]
        return min(same, key=lambda c: c.handle)
