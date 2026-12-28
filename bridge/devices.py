"""Owns the device connections: which there are, how they are doing, scanning.

Every device the bridge knows is a `_Device`. One that has roles is in use and
has a link: a task that keeps it connected (`Radio.stream_device`). One without
roles was only found by a scan.

Requests change what is wanted and return at once; the links follow in the
background, and `changed` is set whenever a new `snapshot` is worth sending.

    connect / disconnect ──► _Device.roles ──► _relink ──► link task
                                                              │ status, readings
    start_scan ──► scan task ──► _on_found                    ▼
                                     └───────────────►  changed, on_reading

Each role belongs to at most one device, because two sources for the same value
would overwrite each other in `FusedState`. In particular there is one trainer,
and its link is the one that gets the `TrainerControl`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Collection, Iterable, Iterator
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

import structlog

from bridge.messages import (
    DeviceErrorData,
    DeviceRole,
    DeviceState,
    DiscoveredDevice,
    SensorDiscoveredData,
)
from bridge.pairings import Pairing, PairingStore
from bridge.roles import kind_for, roles_for, service_for, tags_for
from sensors.ble import BluetoothError, LinkStatus, ScanResult, ServiceKey
from sensors.control import TrainerControl

log = structlog.get_logger(__name__)

# How long a device may be silent during a scan before it counts as gone.
FOUND_EXPIRY_S = 15.0
# Signal strength jitters constantly; smaller changes aren't worth a message.
RSSI_STEP_DB = 5
# A connected device that has sent nothing for this long is worth a word. Not an
# error: many sensors only speak while something turns.
QUIET_S = 10.0
# How long a new link waits for the one it replaces to close.
CLOSE_TIMEOUT_S = 10.0


Measure = Literal["power", "cadence", "heart_rate"]


def _measured(reading: dict) -> Iterator[Measure]:
    if reading.get("instantaneous_power_w") is not None:
        yield "power"
    if reading.get("rpm") or reading.get("instantaneous_cadence_rpm"):
        yield "cadence"
    if reading.get("bpm"):
        yield "heart_rate"


class Radio(Protocol):
    """Where devices come from: `sensors.ble` or `sensors.sim.SimulatedRadio`."""

    def scanning(
        self, on_found: Callable[[ScanResult], None]
    ) -> AbstractAsyncContextManager[None]: ...

    async def stream_device(
        self,
        target: Any,
        services: Collection[ServiceKey],
        on_reading: Callable[[dict], None],
        *,
        on_status: Callable[[LinkStatus], None],
        control: TrainerControl | None,
    ) -> None: ...


class DeviceRequestError(Exception):
    """The request can't be carried out. The message is for the rider."""


@dataclass(eq=False)
class _Link:
    device: _Device
    services: list[ServiceKey]
    control: TrainerControl | None
    task: asyncio.Task | None = None
    listening: bool = False


@dataclass(eq=False)
class _Device:
    address: str
    name: str | None = None
    rssi: int | None = None
    services: set[ServiceKey] = field(default_factory=set)
    roles: set[ServiceKey] = field(default_factory=set)
    state: DeviceState = "available"
    error: BluetoothError | None = None
    link: _Link | None = None
    # From the latest scan, see `ScanResult.handle`.
    handle: Any = None
    seen_at: float = 0.0
    # What has really arrived since it was connected. A trainer without a cadence
    # sensor sends zeros, so cadence counts once it has been something else.
    measures: set[Measure] = field(default_factory=set)
    heard_at: float = 0.0
    quiet: bool = False
    note: str | None = None

    @property
    def label(self) -> str:
        return self.name or f"Unnamed device {self.address[-5:]}"


class DeviceManager:
    def __init__(
        self,
        radio: Radio,
        on_reading: Callable[[dict], None],
        *,
        control: TrainerControl | None = None,
        on_released: Callable[[ServiceKey], None] = lambda _service: None,
        store: PairingStore | None = None,
    ) -> None:
        """`on_reading` and `on_released` (a role has lost its device) are
        called on the event loop. Without a `store` nothing is remembered."""
        self.changed = asyncio.Event()
        self._radio = radio
        self._on_reading = on_reading
        self._on_released = on_released
        self._control = control
        self._store = store
        self._save_failed = False
        self._devices: dict[str, _Device] = {}
        self._closing: set[_Link] = set()
        self._loop = asyncio.get_running_loop()

        self._scanning = False
        self._scan: asyncio.Task | None = None
        self._old_scans: set[asyncio.Task] = set()
        self._scan_until = 0.0
        self._scan_waiters: list[Callable[[str], Awaitable[None]]] = []

    def restore(self, pairings: Iterable[Pairing]) -> None:
        """Start connecting the devices chosen earlier."""
        for pairing in pairings:
            roles = set(pairing.roles)
            for service in pairing.roles:
                holder = self._holder(service)
                if holder is not None:
                    log.warning(
                        "device_role_taken",
                        role=service,
                        used=holder.address,
                        ignored=pairing.address,
                    )
                    roles.discard(service)
            if not roles:
                continue
            device = self._devices[pairing.address] = _Device(
                address=pairing.address,
                name=pairing.name,
                services={*pairing.services, *pairing.roles},
                roles=roles,
            )
            self._relink(device)

    async def close(self) -> None:
        self.stop_scan()
        for device in self._devices.values():
            self._unlink(device)
        tasks = [*self._old_scans, *(link.task for link in self._closing)]
        await asyncio.gather(*tasks, return_exceptions=True)

    # ---- requests ------------------------------------------------------------

    def connect(self, address: str, role: DeviceRole) -> None:
        """Use the device in `role`, taking the role from any other device. For
        a role it already has: try again now, unless that is already under way."""
        device = self._known(address)
        service = service_for(role)
        if service is None:
            raise DeviceRequestError(
                f"There is no use for a {role} sensor: speed is simulated from your power."
            )
        if service in device.roles:
            if device.state not in ("connecting", "connected"):
                self._relink(device)
            self.changed.set()  # the client is waiting for an answer
            return
        if service not in device.services:
            raise DeviceRequestError(f"{device.label} can't be used as {role}.")

        holder = self._holder(service)
        if holder is not None:
            self._release(holder, {service})
        device.roles.add(service)
        log.info("device_paired", address=address, name=device.name, role=service)
        self._relink(device)
        self._save()

    def disconnect(self, address: str, role: DeviceRole | None = None) -> None:
        """Take `role`, or all roles, from the device. Without any left it is
        disconnected and forgotten."""
        device = self._known(address)
        released = set(device.roles) if role is None else device.roles & {service_for(role)}
        if released:
            self._release(device, released)
            self._save()

    def _known(self, address: str) -> _Device:
        device = self._devices.get(address)
        if device is None:
            raise DeviceRequestError(f"Unknown device {address!r}. Scan for devices first.")
        return device

    def _holder(self, service: ServiceKey) -> _Device | None:
        return next((d for d in self._devices.values() if service in d.roles), None)

    def _release(self, device: _Device, services: set[ServiceKey]) -> None:
        device.roles -= services
        log.info("device_released", address=device.address, name=device.name, roles=services)
        self._relink(device)
        for service in services:
            self._on_released(service)

    # ---- links -----------------------------------------------------------------

    def _relink(self, device: _Device) -> None:
        """Replace the device's link by one that fits its roles."""
        self._unlink(device)
        device.error = None
        device.measures = set()
        device.quiet = False
        device.note = None
        device.note = None
        self.changed.set()
        if not device.roles:
            device.state = "available"
            return
        device.state = "connecting"
        link = _Link(
            device,
            services=sorted(device.roles),
            control=self._control if "trainer" in device.roles else None,
        )
        # A device takes one connection at a time, and so does TrainerControl.
        before = [
            old.task
            for old in self._closing
            if old.device.address == device.address or (old.control and link.control)
        ]
        device.link = link
        link.task = asyncio.create_task(
            self._run_link(link, before), name=f"sensor:{device.address}"
        )

    def _unlink(self, device: _Device) -> None:
        link, device.link = device.link, None
        if link is None:
            return
        self._closing.add(link)
        link.task.add_done_callback(lambda _task: self._closing.discard(link))
        link.task.cancel()

    async def _run_link(self, link: _Link, before: list[asyncio.Task]) -> None:
        device = link.device
        if before:
            await asyncio.wait(before, timeout=CLOSE_TIMEOUT_S)

        def on_reading(reading: dict) -> None:
            # bleak calls back from another thread on some platforms.
            self._loop.call_soon_threadsafe(self._deliver, link, reading)

        try:
            await self._radio.stream_device(
                device.handle or device.address,
                link.services,
                on_reading,
                on_status=lambda status: self._on_status(link, status),
                control=link.control,
            )
        except Exception as e:
            # A bug: the radio retries whatever goes wrong with a connection.
            log.exception("device_link_crashed", address=device.address)
            error = BluetoothError("connection_failed", f"Internal error: {e!r}")
            self._on_status(link, LinkStatus("failed", error=error))

    def _deliver(self, link: _Link, reading: dict) -> None:
        # Readings may still be in the queue when a link is replaced.
        device = link.device
        if device.link is not link:
            return
        device.heard_at = self._loop.time()
        new = set(_measured(reading)) - device.measures
        if new or device.quiet:
            device.measures |= new
            device.quiet = False
            self.changed.set()
        self._on_reading(reading)

    def _listen(self, link: _Link) -> None:
        """Notice when a connected device falls silent."""
        device = link.device
        if device.link is not link or device.state != "connected":
            link.listening = False
            return
        left = device.heard_at + QUIET_S - self._loop.time()
        if left <= 0 and not device.quiet:
            log.info("device_quiet", address=device.address, name=device.name)
            device.quiet = True
            self.changed.set()
        self._loop.call_later(max(left, QUIET_S / 10), self._listen, link)

    def _on_status(self, link: _Link, status: LinkStatus) -> None:
        device = link.device
        if device.link is not link:
            return
        if (status.state, status.error, status.note) != (device.state, device.error, device.note):
            self.changed.set()
        if status.state == "connected" and device.state != "connected":
            device.measures = set()
            device.heard_at = self._loop.time()
        if status.state != "connected":
            device.quiet = False
        device.state = status.state
        device.error = status.error
        device.note = status.note
        if status.state == "connected" and not link.listening:
            link.listening = True
            self._loop.call_later(QUIET_S, self._listen, link)
        if status.error is not None and status.state != "connected":
            device.handle = None  # may be stale
        if status.services is not None and status.services != device.services:
            device.services = set(status.services)
            self.changed.set()
            self._save()

    # ---- scanning ----------------------------------------------------------------

    def start_scan(self, duration_s: float, on_error: Callable[[str], Awaitable[None]]) -> None:
        """Scan for `duration_s` from now, also if a scan is already running.
        `on_error` gets the reason if it can't start."""
        self._scan_until = self._loop.time() + duration_s
        if not self._scanning:
            self._scan_waiters.append(on_error)
        if self._scan is None:
            self._scan = asyncio.create_task(self._run_scan(set(self._old_scans)), name="scan")

    def stop_scan(self) -> None:
        scan = self._scan
        if scan is None:
            return
        self._old_scans.add(scan)
        scan.add_done_callback(self._old_scans.discard)
        scan.cancel()
        self._scan_ended()

    def _scan_ended(self) -> None:
        self._scan = None
        self._scanning = False
        self._scan_waiters = []
        self.changed.set()

    async def _run_scan(self, before: set[asyncio.Task]) -> None:
        if before:
            await asyncio.wait(before, timeout=CLOSE_TIMEOUT_S)
        try:
            async with self._radio.scanning(self._on_found):
                self._scanning = True
                self._scan_waiters = []
                for device in self._devices.values():
                    device.seen_at = self._loop.time()  # a fresh chance to show up
                self.changed.set()
                while (left := self._scan_until - self._loop.time()) > 0:
                    await asyncio.sleep(min(left, 1.0))
                    self._drop_silent()
            self._scan_ended()
        except Exception as e:
            if isinstance(e, BluetoothError):
                log.warning("scan_failed", reason=e.reason, error=str(e))
            else:
                log.exception("scan_crashed")
            waiters = self._scan_waiters
            self._scan_ended()
            for on_error in waiters:
                await on_error(str(e))

    def _on_found(self, result: ScanResult) -> None:
        device = self._devices.get(result.address)
        if device is None:
            device = self._devices[result.address] = _Device(result.address)
            log.info("device_found", address=result.address, name=result.name)
            self.changed.set()
            self._follow_watch(device, result)
        device.seen_at = self._loop.time()
        device.handle = result.handle
        if device.name is None and result.name is not None:
            device.name = result.name
            self.changed.set()
        if not device.services.issuperset(result.services):
            # Added up, because one advertisement may not list all of them.
            device.services.update(result.services)
            self.changed.set()
        if result.rssi is not None and (
            device.rssi is None or abs(result.rssi - device.rssi) >= RSSI_STEP_DB
        ):
            device.rssi = result.rssi
            self.changed.set()

    def _follow_watch(self, found: _Device, result: ScanResult) -> None:
        """Watches that send a pulse change their address every quarter of an hour, so
        a paired one is never found again. If one with exactly the same name turns up
        while it is missing, that is the one the rider chose. For heart rate only: a
        name isn't enough to take control of a trainer."""
        if result.name is None or "hr" not in result.services:
            return
        missing = [
            d
            for d in self._devices.values()
            if d.roles == {"hr"} and d.name == result.name and d.state in ("failed", "reconnecting")
        ]
        if len(missing) != 1:
            return
        [old] = missing
        log.info("device_has_a_new_address", name=old.name, old=old.address, new=found.address)
        self._unlink(old)
        del self._devices[old.address]
        found.name, found.services, found.roles = old.name, set(result.services), {"hr"}
        found.handle = result.handle
        self._relink(found)
        self._save()

    def _drop_silent(self) -> None:
        deadline = self._loop.time() - FOUND_EXPIRY_S
        for device in list(self._devices.values()):
            if not device.roles and device.seen_at < deadline:
                del self._devices[device.address]
                self.changed.set()

    # ---- output --------------------------------------------------------------------

    def _name(self, device: _Device) -> str:
        """Two trainers of the same model often have the same name."""
        same = sum(d.label == device.label for d in self._devices.values())
        return device.label if same == 1 else f"{device.label} ({device.address[-5:]})"

    def snapshot(self) -> SensorDiscoveredData:
        return SensorDiscoveredData(
            scanning=self._scanning,
            remembered=self._store is not None and not self._save_failed,
            devices=[
                DiscoveredDevice(
                    id=d.address,
                    name=self._name(d),
                    kind=kind_for(d.services),
                    rssi=d.rssi,
                    connected=d.state == "connected",
                    services=tags_for(d.services),
                    state=d.state,
                    error=DeviceErrorData(reason=d.error.reason, message=str(d.error))
                    if d.error is not None
                    else None,
                    roles=roles_for(d.services),
                    active_roles=roles_for(d.roles),
                    measures=sorted(d.measures) if d.state == "connected" else [],
                    quiet=d.quiet,
                    note=d.note,
                )
                for d in self._devices.values()
            ],
        )

    def _save(self) -> None:
        if self._store is None:
            return
        try:
            self._store.save(
                [
                    Pairing(
                        address=d.address,
                        name=d.name,
                        roles=sorted(d.roles),
                        services=sorted(d.services),
                    )
                    for d in self._devices.values()
                    if d.roles
                ]
            )
            self._save_failed = False
        except OSError as e:
            log.error("pairings_not_saved", path=str(self._store.path), error=str(e))
            self._save_failed = True
        self.changed.set()
