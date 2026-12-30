"""BLE connection plumbing — scan, connect, subscribe, auto-reconnect.

The CLI and the bridge call into here. We keep BLE-specific code (bleak
imports, retry loops, characteristic plumbing) in one place so the callers stay
readable and the BLE logic is testable against fakes.

`scanning` and `stream_device` together are what `bridge.devices.Radio` asks
for; `sensors.sim.SimulatedRadio` is the other implementation.
"""

from __future__ import annotations

import asyncio
import dataclasses
import re
import sys
from collections.abc import AsyncIterator, Awaitable, Callable, Collection
from contextlib import asynccontextmanager, nullcontext, suppress
from typing import Literal, get_args

import structlog
from bleak import BleakClient, BleakScanner
from bleak.backends.characteristic import BleakGATTCharacteristic
from bleak.backends.device import BLEDevice
from bleak.backends.scanner import AdvertisementData
from bleak.exc import (
    BleakBluetoothNotAvailableError,
    BleakBluetoothNotAvailableReason,
    BleakDBusError,
    BleakDeviceNotFoundError,
    BleakError,
)

from sensors import gatt
from sensors.control import TrainerControl
from sensors.profiles import cadence, ftms, hr, power

log = structlog.get_logger(__name__)


ServiceKey = Literal["hr", "power", "cadence", "trainer"]
# Runtime view of the same set, for CLI choices and config validation.
SERVICE_KEYS: tuple[ServiceKey, ...] = get_args(ServiceKey)


# Service UUIDs we filter for in scans. Lowercase for case-insensitive comparison.
CYCLING_SERVICE_UUIDS: dict[str, ServiceKey] = {
    hr.SERVICE_UUID: "hr",
    power.SERVICE_UUID: "power",
    cadence.SERVICE_UUID: "cadence",
    ftms.SERVICE_UUID: "trainer",
}


# Map ServiceKey → (characteristic UUID, parser callable).
_SERVICE_REGISTRY: dict[ServiceKey, tuple[str, Callable]] = {
    "hr": (hr.CHARACTERISTIC_UUID, hr.parse),
    "power": (power.CHARACTERISTIC_UUID, power.parse),
    "cadence": (cadence.CHARACTERISTIC_UUID, cadence.parse),
    "trainer": (ftms.CHARACTERISTIC_UUID, ftms.parse),
}


# Auto-reconnect tuning. Exponential 1 → 2 → 4 → 8 → 16 → 30 (capped).
_RECONNECT_INITIAL_S = 1.0
_RECONNECT_MAX_S = 30.0


# CoreBluetooth reports this when it couldn't measure the signal.
_RSSI_UNKNOWN = 127


@dataclasses.dataclass
class ScanResult:
    address: str
    name: str | None
    rssi: int | None
    services: list[ServiceKey]
    # Pass this to `stream_device` instead of the address to connect without
    # searching for the device again.
    handle: BLEDevice | None = None


# ---------------------------------------------------------------------------
# What can go wrong, in words for the rider
# ---------------------------------------------------------------------------

ErrorReason = Literal[
    "bluetooth_off",
    "bluetooth_denied",
    "bluetooth_unavailable",
    "not_found",
    "unsupported",
    "connection_failed",
]


class BluetoothError(Exception):
    """Something the rider may be able to fix. The message tells them how."""

    def __init__(self, reason: ErrorReason, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def _radio_error(e: Exception) -> BluetoothError | None:
    """`e` as a problem with this computer's Bluetooth, or None if it isn't one."""
    if isinstance(e, BleakBluetoothNotAvailableError):
        reasons = BleakBluetoothNotAvailableReason
        if e.reason is reasons.POWERED_OFF:
            return BluetoothError("bluetooth_off", "Bluetooth is turned off. Turn it on.")
        if e.reason in (
            reasons.DENIED_BY_USER,
            reasons.DENIED_BY_SYSTEM,
            reasons.DENIED_BY_UNKNOWN,
        ):
            return BluetoothError(
                "bluetooth_denied",
                "FreeWheel isn't allowed to use Bluetooth. Allow it in the system's privacy "
                "settings: for FreeWheel if you opened it as an app, otherwise for the program "
                "that started it (such as Terminal). Then start FreeWheel again.",
            )
        return BluetoothError(
            "bluetooth_unavailable", f"Bluetooth isn't available on this computer: {e.args[0]}"
        )
    if isinstance(e, BleakDBusError) and e.dbus_error == "org.bluez.Error.NotReady":
        return BluetoothError("bluetooth_off", "Bluetooth is turned off. Turn it on.")
    return None


# Trainers in particular: they show up in a scan, then don't let a second one in.
_ONE_APP_ONLY = "Many devices connect to one app at a time, so close all others that use it, also on your phone."


def _connection_error(e: Exception) -> BluetoothError:
    if isinstance(e, BluetoothError):
        return e
    radio = _radio_error(e)
    if radio is not None:
        return radio
    if isinstance(e, BleakDeviceNotFoundError | TimeoutError):
        return BluetoothError(
            "not_found",
            "The device doesn't answer. Wake it up (pedal, or put the strap on) and bring it "
            f"closer. {_ONE_APP_ONLY}",
        )
    return BluetoothError(
        "connection_failed", f"The connection failed: {e or type(e).__name__}. {_ONE_APP_ONLY}"
    )


# macOS keeps the address of a device to itself and makes up an ID, which no other
# computer knows. Everywhere else it is the address.
_MADE_UP_ID = re.compile(r"[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}", re.IGNORECASE)
_BLUETOOTH_ADDRESS = re.compile(r"[0-9A-F]{2}([:-][0-9A-F]{2}){5}", re.IGNORECASE)


def _from_another_system(address: str) -> BluetoothError | None:
    """Why `address` can't lead to a device from here, if it is one of those that
    only mean something on another system."""
    foreign = _BLUETOOTH_ADDRESS if sys.platform == "darwin" else _MADE_UP_ID
    if not foreign.fullmatch(address):
        return None
    return BluetoothError(
        "not_found",
        "This device was chosen on another computer, which knows it under an ID of its own. "
        "Search, and choose it again here.",
    )


# ---------------------------------------------------------------------------
# Scanning
# ---------------------------------------------------------------------------


def _cycling_services(adv: AdvertisementData) -> list[ServiceKey]:
    # Fitness machines also announce themselves with data of their service, and some
    # leave it out of the list ([FTMS] 3.1).
    uuids = [*(adv.service_uuids or []), *(adv.service_data or {})]
    keys = {CYCLING_SERVICE_UUIDS.get(uuid.lower()) for uuid in uuids}
    return sorted(keys - {None})


@asynccontextmanager
async def scanning(on_found: Callable[[ScanResult], None]) -> AsyncIterator[None]:
    """Scan for as long as the context is open. `on_found` is called on the
    event loop for every advertisement of a cycling device, so many times per
    device. Raises `BluetoothError` if scanning can't start."""
    loop = asyncio.get_running_loop()

    def on_advertisement(device: BLEDevice, adv: AdvertisementData) -> None:
        services = _cycling_services(adv)
        if services:
            result = ScanResult(
                address=device.address,
                name=device.name or adv.local_name,
                rssi=None if adv.rssi == _RSSI_UNKNOWN else adv.rssi,
                services=services,
                handle=device,
            )
            # Some backends call back from another thread.
            loop.call_soon_threadsafe(on_found, result)

    scanner = None
    try:
        scanner = BleakScanner(on_advertisement)
        await scanner.start()
    except asyncio.CancelledError:
        # It may have got far enough to leave the radio scanning.
        if scanner is not None:
            with suppress(Exception):
                await scanner.stop()
        raise
    except (BleakError, OSError) as e:
        raise _radio_error(e) or BluetoothError(
            "bluetooth_unavailable", f"Scanning for devices failed: {e or type(e).__name__}"
        ) from e
    log.info("scan_started")
    try:
        yield
    finally:
        try:
            await scanner.stop()
        except (BleakError, OSError) as e:
            log.warning("scan_stop_failed", error=str(e))
        log.info("scan_stopped")


async def scan(seconds: float = 10.0) -> list[ScanResult]:
    """Scan for cycling-relevant BLE devices.

    Filters to devices whose advertising data lists at least one of the four
    cycling services. Some HR straps only advertise their service when in
    pairing mode — if a known device doesn't show up, put it in pairing mode
    and re-scan.
    """
    log.info("scan_start", seconds=seconds)
    discovered: dict[str, tuple[BLEDevice, AdvertisementData]] = await BleakScanner.discover(
        timeout=seconds, return_adv=True
    )

    out: list[ScanResult] = []
    for address, (device, adv) in discovered.items():
        matched = _cycling_services(adv)
        if matched:
            out.append(
                ScanResult(
                    address=address,
                    name=device.name or adv.local_name,
                    rssi=adv.rssi,
                    services=matched,
                )
            )

    log.info("scan_done", found=len(out))
    return out


# ---------------------------------------------------------------------------
# Connections
# ---------------------------------------------------------------------------

LinkState = Literal["connecting", "connected", "reconnecting", "failed"]


@dataclasses.dataclass(frozen=True)
class LinkStatus:
    """How a connection is doing.

    connecting    first attempt, nothing known yet
    connected     subscribed; `error` is set if one of several services is missing
    reconnecting  the link dropped; trying to get it back
    failed        the latest attempt failed for the reason in `error`

    `stream_device` keeps trying in every state, including `failed`.
    """

    state: LinkState
    error: BluetoothError | None = None
    # The cycling services the device really has. None until we have looked.
    services: frozenset[ServiceKey] | None = None
    # Something worth knowing about a device that works, for the rider.
    note: str | None = None


_SERVICE_NAMES: dict[ServiceKey, str] = {
    "hr": "heart rate",
    "power": "power meter",
    "cadence": "cadence",
    "trainer": "smart trainer",
}


def _services_of(client: BleakClient) -> frozenset[ServiceKey]:
    return frozenset(
        service
        for service, (char_uuid, _parser) in _SERVICE_REGISTRY.items()
        if gatt.find(client, char_uuid) is not None
    )


async def _subscribe(
    client: BleakClient,
    services: Collection[ServiceKey],
    handler: Callable[[ServiceKey], Callable[[BleakGATTCharacteristic, bytearray], None]],
) -> dict[ServiceKey, Exception]:
    """Returns what went wrong with some of the services. Raises if none works: one
    that doesn't is no reason to go without the others."""
    refused: dict[ServiceKey, Exception] = {}
    for service in services:
        try:
            char = gatt.find(client, _SERVICE_REGISTRY[service][0])
            await client.start_notify(char, handler(service))
        except Exception as e:
            log.warning("subscribing_failed", service=service, error=repr(e))
            refused[service] = e
            if len(refused) == len(services) or not client.is_connected:
                raise
    return refused


# Characteristics through which trainers are controlled with a protocol of their
# makers: Tacx (ANT+ FE-C over Bluetooth), older Wahoo, older Saris/CycleOps.
_MAKERS_CONTROL = (
    "6e40fec3-b5a3-f393-e0a9-e50e24dcca9e",
    "a026e005-0a7d-4ab3-97fa-f1500f9feb8b",
    "c0f4013a-a837-4165-bab9-654ef70747c6",
)

_MAKERS_PROTOCOL = (
    "This is a smart trainer that can only be controlled with a protocol of its maker, which "
    "FreeWheel doesn't speak. It measures, but hills and ERG don't reach it. New firmware may "
    "add the standard one (FTMS)."
)


def _speaks_only_its_own(client: BleakClient, found: Collection[ServiceKey]) -> bool:
    return "trainer" not in found and any(
        gatt.find(client, uuid) is not None for uuid in _MAKERS_CONTROL
    )


# Sensors that can do either speed or cadence offer the same service in both cases,
# and only their data tells. This many readings make it certain.
_SPEED_ONLY_READINGS = 5

_SPEED_ONLY = BluetoothError(
    "unsupported",
    "This sensor measures the speed of a wheel, which FreeWheel has no use for: speed is "
    "worked out from your power. If the sensor can be switched to cadence, do that.",
)


async def stream(
    address: str,
    service: ServiceKey,
    on_reading: Callable[[dict], Awaitable[None] | None],
    *,
    stop_event: asyncio.Event | None = None,
    control: TrainerControl | None = None,
) -> None:
    """`stream_device` for a single service."""
    await stream_device(address, (service,), on_reading, stop_event=stop_event, control=control)


async def stream_device(
    target: str | BLEDevice,
    services: Collection[ServiceKey],
    on_reading: Callable[[dict], Awaitable[None] | None],
    *,
    on_status: Callable[[LinkStatus], None] | None = None,
    stop_event: asyncio.Event | None = None,
    control: TrainerControl | None = None,
    client_type: Callable[..., BleakClient] | None = None,
) -> None:
    """Connect to `target`, subscribe to the characteristic of each service,
    deliver each parsed reading (as a plain dict) to `on_reading`. Reconnects
    forever with exponential backoff up to 30 s. Cancel the task or set
    `stop_event` to exit cleanly.

    One connection carries all services: some platforms have only one link per
    device, so closing one of two would cut off the other.

    `on_status` is called on the event loop whenever the state may have changed.

    The connection is read-only unless `control` is given, which then takes
    control of the trainer on every (re)connect.

    `client_type` stands in for bleak's client in simulations.
    """
    address = target if isinstance(target, str) else target.address
    services = tuple(services)
    # RPM isn't transmitted; it's derived from the delta between readings.
    rpm_trackers = {"cadence": cadence.CrankRpmTracker(), "power": cadence.CrankRpmTracker()}
    speed_only = 0  # readings in a row
    backoff = _RECONNECT_INITIAL_S
    loop = asyncio.get_running_loop()
    was_connected = False

    def report(state: LinkState, **details: object) -> None:
        if on_status is not None:
            on_status(LinkStatus(state, **details))

    def notify_handler(
        service: ServiceKey,
    ) -> Callable[[BleakGATTCharacteristic, bytearray], None]:
        _uuid, parser = _SERVICE_REGISTRY[service]

        def on_notify(_char: BleakGATTCharacteristic, raw: bytearray) -> None:
            try:
                reading = parser(bytes(raw))
            except Exception as e:
                log.error(
                    "parse_error",
                    address=address,
                    service=service,
                    error=str(e),
                    raw=bytes(raw).hex(),
                )
                return

            payload = dataclasses.asdict(reading)
            if service in rpm_trackers:
                # Power meters on the cranks or pedals count turns as well.
                payload["rpm"] = rpm_trackers[service].update(reading, loop.time())
            if service == "cadence":
                loop.call_soon_threadsafe(on_turns, reading)

            payload = {"address": address, "service": service, **payload}
            log.debug("reading", **payload)

            result = on_reading(payload)
            if asyncio.iscoroutine(result):
                # Schedule the coroutine on the running loop without blocking.
                asyncio.run_coroutine_threadsafe(result, loop)

        return on_notify

    # How the current connection turned out: the arguments of its `connected` report.
    connected: dict[str, object] = {}

    def on_turns(reading: cadence.CscReading) -> None:
        nonlocal speed_only
        before = speed_only >= _SPEED_ONLY_READINGS
        counts_wheel = reading.cumulative_wheel_revs is not None
        counts_cranks = reading.cumulative_crank_revs is not None
        speed_only = speed_only + 1 if counts_wheel and not counts_cranks else 0
        after = speed_only >= _SPEED_ONLY_READINGS
        if connected and before != after:
            report("connected", **(connected | ({"error": _SPEED_ONLY} if after else {})))

    report("connecting")
    if stop_event is None and (foreign := _from_another_system(address)) is not None:
        log.warning("device_from_another_system", address=address)
        report("failed", error=foreign)
        await asyncio.Future()  # nothing to try; until cancelled
    while True:
        if stop_event is not None and stop_event.is_set():
            return

        disconnected = asyncio.Event()

        # `ev=disconnected` binds this iteration's Event at function-definition
        # time. Without it, the closure would capture `disconnected` by reference
        # and a stale callback firing after we'd moved on would set the wrong
        # event. See ruff B023.
        def _on_disconnect(_client: BleakClient, ev: asyncio.Event = disconnected) -> None:
            # bleak invokes this from a non-asyncio thread on some backends.
            loop.call_soon_threadsafe(ev.set)

        try:
            log.info("connecting", address=address, services=services)
            # Don't diff the first reading of this connection against one
            # from before the gap.
            for tracker in rpm_trackers.values():
                tracker.reset()
            speed_only = 0
            async with (client_type or BleakClient)(
                target, disconnected_callback=_on_disconnect
            ) as client:
                found = _services_of(client)
                missing = [s for s in services if s not in found]
                problem = None
                if missing:
                    log.warning("services_missing", address=address, missing=missing)
                    text = (
                        "The device doesn't provide "
                        + " or ".join(_SERVICE_NAMES[s] for s in missing)
                        + " data."
                    )
                    if not found:
                        # Seen on a trainer that another app was connected to.
                        text += f" If it should, something else may be using it. {_ONE_APP_ONLY}"
                    problem = BluetoothError("unsupported", text)
                subscribed = [s for s in services if s in found]
                if not subscribed:
                    report("failed", error=problem, services=found or None)
                    raise problem
                refused = await _subscribe(client, subscribed, notify_handler)
                if refused:
                    problem = _connection_error(next(iter(refused.values())))
                    subscribed = [s for s in subscribed if s not in refused]
                log.info("connected", address=address, services=subscribed)
                was_connected = True
                backoff = _RECONNECT_INITIAL_S  # success — reset
                connected = {
                    "error": problem,
                    "services": found,
                    "note": _MAKERS_PROTOCOL if _speaks_only_its_own(client, found) else None,
                }
                report("connected", **connected)

                async with (
                    control.session(client, address) if control is not None else nullcontext()
                ):
                    # Block until either the device drops or we're asked to stop.
                    if stop_event is not None:
                        stop_task = asyncio.create_task(stop_event.wait())
                        disc_task = asyncio.create_task(disconnected.wait())
                        try:
                            await asyncio.wait(
                                {stop_task, disc_task}, return_when=asyncio.FIRST_COMPLETED
                            )
                        finally:
                            # Also runs when this coroutine itself is cancelled, so
                            # the two waiters never outlive it.
                            stop_task.cancel()
                            disc_task.cancel()
                        if stop_event.is_set():
                            for service in subscribed:
                                char = gatt.find(client, _SERVICE_REGISTRY[service][0])
                                await client.stop_notify(char)
                            log.info("stopped", address=address, services=subscribed)
                            return
                    else:
                        await disconnected.wait()

                connected = {}
                log.info("disconnected", address=address, services=services)
                report("reconnecting")

        except asyncio.CancelledError:
            raise
        except Exception as e:
            connected = {}
            # Everything is retried, also what looks like a bug: bleak asserts
            # and dereferences None when a link drops at the wrong moment.
            if not isinstance(e, BluetoothError | TimeoutError | BleakError | OSError):
                log.exception("connection_crashed", address=address)
            problem = _connection_error(e)
            log.warning(
                "connect_failed",
                address=address,
                services=services,
                reason=problem.reason,
                error=str(e),
                error_type=type(e).__name__,
            )
            # A device we had a moment ago is most likely just out of range,
            # which needs patience rather than action.
            transient = problem.reason in ("not_found", "connection_failed")
            report("reconnecting" if was_connected and transient else "failed", error=problem)
            # What a scan returned may have gone stale; let bleak search.
            target = address

        log.info(
            "reconnect_in",
            address=address,
            services=services,
            seconds=round(backoff, 1),
        )
        if stop_event is None:
            await asyncio.sleep(backoff)
        else:
            # Sleep, but wake immediately if we're asked to stop mid-backoff.
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=backoff)
            except TimeoutError:
                pass
        backoff = min(backoff * 2, _RECONNECT_MAX_S)
