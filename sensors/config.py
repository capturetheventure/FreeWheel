"""Devices file loading — shared by `sensors monitor` and the bridge.

The file format is a list of `[[device]]` tables:

    [[device]]
    address = "AA:BB:CC:DD:EE:FF"   # MAC on Linux/Windows, CoreBluetooth UUID on macOS
    service = "trainer"             # one of sensors.ble.SERVICE_KEYS
    name    = "My trainer"          # optional, for humans only
"""

from __future__ import annotations

import tomllib
from pathlib import Path
from typing import Any

from sensors.ble import SERVICE_KEYS


class DeviceConfigError(ValueError):
    """The devices file is missing required content or is malformed."""


def load_devices(path: Path) -> list[dict[str, Any]]:
    """Parse and validate a devices file. Raises `DeviceConfigError`."""
    try:
        with path.open("rb") as f:
            cfg = tomllib.load(f)
    except tomllib.TOMLDecodeError as e:
        raise DeviceConfigError(f"{path} is not valid TOML: {e}") from e

    devices = cfg.get("device", [])
    if not isinstance(devices, list) or not devices:
        raise DeviceConfigError(f"No [[device]] entries in {path}.")

    for d in devices:
        if not isinstance(d, dict) or "address" not in d or "service" not in d:
            raise DeviceConfigError(f"Each [[device]] needs `address` and `service` (got {d!r}).")
        if d["service"] not in SERVICE_KEYS:
            raise DeviceConfigError(
                f"device {d['address']}: service must be one of "
                f"{'/'.join(SERVICE_KEYS)} (got {d['service']!r})."
            )
    return devices
