"""Why this computer's Bluetooth can't be used, before anybody searches for a device.

For the app: there, no terminal says what is missing. Only Linux needs it, where
Bluetooth is a service that can be absent, stopped or closed to this user; the other
systems say enough when a search starts (`sensors.ble`).
"""

from __future__ import annotations

import asyncio
import sys
from collections.abc import Awaitable, Callable

import structlog

from bridge.messages import AppProblemData

log = structlog.get_logger(__name__)

_ANSWER_S = 3.0
_BLUEZ = "org.bluez"

Check = Callable[[], Awaitable[AppProblemData | None]]


def check_for_this_system(platform: str = sys.platform) -> Check | None:
    return bluez_problem if platform == "linux" else None


async def bluez_problem() -> AppProblemData | None:
    from dbus_fast import BusType, Message, MessageType
    from dbus_fast.aio import MessageBus

    bus = None
    try:
        async with asyncio.timeout(_ANSWER_S):
            bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
            answer = await bus.call(
                Message(
                    destination=_BLUEZ,
                    path="/",
                    interface="org.freedesktop.DBus.ObjectManager",
                    member="GetManagedObjects",
                )
            )
    except Exception as e:
        log.debug("bluetooth_check_failed", error=repr(e))
        # A bus that is there but silent is busy starting something: ask again later.
        return None if isinstance(e, TimeoutError) else NO_BUS
    finally:
        if bus is not None:
            bus.disconnect()
    if answer.message_type is MessageType.ERROR:
        return _refusal(answer.error_name)
    return _adapters(answer.body[0])


def _refusal(error_name: str) -> AppProblemData:
    log.debug("bluetooth_check_refused", error=error_name)
    return DENIED if error_name.endswith(".AccessDenied") else NOT_RUNNING


def _adapters(objects: dict) -> AppProblemData | None:
    adapters = [each[f"{_BLUEZ}.Adapter1"] for each in objects.values() if _is_adapter(each)]
    if not adapters:
        return NO_ADAPTER
    if not any(each["Powered"].value for each in adapters if "Powered" in each):
        return OFF
    return None


def _is_adapter(interfaces: dict) -> bool:
    return f"{_BLUEZ}.Adapter1" in interfaces


NO_BUS = AppProblemData(
    reason="bluetooth_unavailable",
    message="FreeWheel can't reach this computer's system services (D-Bus), and through them "
    "Bluetooth. Restarting the computer may help.",
)
NOT_RUNNING = AppProblemData(
    reason="bluetooth_unavailable",
    message="The Bluetooth service of this computer (bluetoothd) isn't running. Turn Bluetooth "
    "on in the system settings. If there is no switch for it, install the package “bluez” "
    "and restart the computer.",
)
DENIED = AppProblemData(
    reason="bluetooth_denied",
    message="This user isn't allowed to use Bluetooth. On some systems it takes being in the "
    "group “bluetooth” or “lp”, and logging in again.",
)
NO_ADAPTER = AppProblemData(
    reason="bluetooth_unavailable",
    message="This computer has no Bluetooth, or it is disabled. If it has a switch or key for "
    "it, use that. Otherwise a USB adapter for Bluetooth 4.0 or newer adds it.",
)
OFF = AppProblemData(
    reason="bluetooth_off",
    message="Bluetooth is turned off. Turn it on in the system settings.",
)
