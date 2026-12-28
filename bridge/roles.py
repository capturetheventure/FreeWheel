"""The one place that translates between the two device vocabularies.

`sensors/`, `devices.toml`, readings and the paired-devices file say what a
device provides with a `ServiceKey` (`hr`, `power`, …). The WebSocket protocol
speaks of roles (`heart_rate`, `power_meter`, …) and BLE service tags
(`cycling_power`, …). Everything in the bridge uses `ServiceKey` and converts
here, on the way in and out of a message.
"""

from __future__ import annotations

from collections.abc import Collection
from typing import NamedTuple

from bridge.messages import DeviceRole, SensorKind
from sensors.ble import ServiceKey


class _Row(NamedTuple):
    service: ServiceKey
    role: DeviceRole
    tag: str


# In order of precedence for `kind`: a trainer that also reports power and
# cadence is a trainer.
_TABLE = (
    _Row("trainer", "trainer", "ftms"),
    _Row("power", "power_meter", "cycling_power"),
    _Row("hr", "heart_rate", "heart_rate"),
    _Row("cadence", "cadence", "cycling_speed_cadence"),
)


def service_for(role: DeviceRole) -> ServiceKey | None:
    """None for `speed`: the protocol knows that role, but nothing here uses a
    speed sensor because speed is simulated."""
    return next((row.service for row in _TABLE if row.role == role), None)


def roles_for(services: Collection[ServiceKey]) -> list[DeviceRole]:
    return [row.role for row in _TABLE if row.service in services]


def tags_for(services: Collection[ServiceKey]) -> list[str]:
    return [row.tag for row in _TABLE if row.service in services]


def kind_for(services: Collection[ServiceKey]) -> SensorKind:
    return next(iter(roles_for(services)), "unknown")
