"""A shelf of simulated devices, as different as real ones are.

`sensors.sim` has the two that a simulated ride starts with. Here are those that
strangers may own: trainers that take a power and no gradient, or nothing at all;
some that answer oddly; sensors of every kind. All are ridden by the same
`SimulatedRider`, and each is found, chosen and connected like a real one.

Unlike there, everything goes through the code for real devices: a `SimulatedClient`
takes the place of bleak's, so data arrives as bytes, and `sensors.ble` and
`sensors.control` can't tell the difference.

What the profiles do is made up from the standard and from reports about real
devices (docs/HARDWARE.md). They prove how FreeWheel reacts, not how a product
behaves.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from types import SimpleNamespace

import structlog
from bleak.exc import BleakDeviceNotFoundError, BleakError

from sensors import ble, sim
from sensors.ble import LinkStatus, ScanResult, ServiceKey
from sensors.control import LEVEL_PER_PCT, LEVEL_WHEN_FLAT, TrainerControl
from sensors.profiles import device_info
from sensors.profiles import ftms_control as fc
from sensors.sim_rider import TICK_S, SimulatedRider

log = structlog.get_logger(__name__)

# How long a device takes to connect.
CONNECT_S = 0.5


@dataclass(frozen=True)
class DeviceProfile:
    key: str
    name: str
    about: str  # for the list on the command line
    services: tuple[ServiceKey, ...]
    # What an advertisement says, if that isn't everything.
    advertises: tuple[ServiceKey, ...] | None = None
    rssi: int = -60

    # ---- trainers: what they can be told
    control_point: bool = True
    gradient: bool = False
    power: bool = False
    level: bool = False
    power_range: tuple[int, int, int] | None = (0, 1000, 1)
    level_range: tuple[int, int, int] = (0, 200, 1)
    makers_protocol: bool = False

    # ---- trainers: how they answer
    says_features: bool = True
    refuses_control: bool = False
    freezes_when_asked: bool = False  # for control; it stops sending
    answers: bool = True
    answers_after_s: float = 0.0
    loses_control_every_s: float | None = None
    changed_by_buttons_every_s: float | None = None
    hangs_up_below_s: float | None = None  # between two writes
    steepest_pct: float | None = None  # refuses more, without saying so
    steepest_descent_pct: float | None = None

    # ---- data
    speed: bool = True
    cadence: bool = True
    fake_cadence_rpm: float | None = None
    split: bool = False  # one record in two notifications
    reports_level: bool = False
    gain: float = 1.0  # what it makes of the rider's power
    wheel: bool = False
    crank: bool = True
    every_s: float = TICK_S  # how often it sends
    asleep_s: tuple[float, float] | None = None  # from, to: ride time
    changes_address: bool = False


_TRAINER = ("trainer", "power", "cadence")

FLEET: tuple[DeviceProfile, ...] = (
    DeviceProfile(
        "full", "Sim Trainer", "does everything", _TRAINER, gradient=True, power=True, level=True
    ),
    DeviceProfile(
        "twin",
        "Sim Trainer",
        "a second one with the same name",
        ("trainer",),
        gradient=True,
        power=True,
        rssi=-78,
    ),
    DeviceProfile("erg-only", "Sim ERG Trainer", "holds a power, no gradients", _TRAINER, power=True),
    DeviceProfile("levels", "Sim Level Trainer", "resistance levels only", ("trainer",), level=True),
    DeviceProfile(
        "measures-only", "Sim Classic", "a classic trainer: only data", ("trainer",),
        control_point=False,
    ),
    DeviceProfile(
        "makers-protocol", "Sim Old Smart", "Cycling Power and a protocol of its maker",
        ("power",), makers_protocol=True, wheel=True,
    ),
    DeviceProfile(
        "taken", "Sim Taken Trainer", "another app has control of it", _TRAINER,
        gradient=True, power=True, refuses_control=True,
    ),
    DeviceProfile(
        "bike", "Sim Spin Bike", "a bike with a knob; freezes when asked for control",
        ("trainer",), freezes_when_asked=True, reports_level=True,
    ),
    DeviceProfile(
        "buttons", "Sim Smart Bike", "changed by its own buttons now and then", ("trainer",),
        gradient=True, power=True, changed_by_buttons_every_s=20.0,
    ),
    DeviceProfile(
        "no-cadence", "Sim Budget", "power only, in split records, vague about itself",
        ("trainer",), gradient=True, power=True, says_features=False, power_range=None,
        cadence=False, split=True,
    ),
    DeviceProfile(
        "fake-cadence", "Sim Starter", "always reports 30 rpm", ("trainer",),
        gradient=True, power=True, power_range=(0, 600, 1), fake_cadence_rpm=30.0,
    ),
    DeviceProfile(
        "narrow", "Sim Gentle", "50 to 400 W in steps of 10, refuses more than 6 % and descents",
        ("trainer",), gradient=True, power=True, power_range=(50, 400, 10),
        steepest_pct=6.0, steepest_descent_pct=0.0,
    ),
    DeviceProfile(
        "forgetful", "Sim Forgetful", "loses control every 15 s", ("trainer",),
        gradient=True, power=True, loses_control_every_s=15.0,
    ),
    DeviceProfile(
        "silent", "Sim Silent", "obeys, but never answers", ("trainer",),
        gradient=True, power=True, answers=False,
    ),
    DeviceProfile(
        "slow", "Sim Slow", "answers after 1.5 s", ("trainer",),
        gradient=True, power=True, answers_after_s=1.5,
    ),
    DeviceProfile(
        "hangs-up", "Sim Fragile", "drops the connection when written to too often", ("trainer",),
        gradient=True, power=True, hangs_up_below_s=0.8,
    ),
    DeviceProfile("strap", "Sim Strap", "heart rate", ("hr",), every_s=1.0, rssi=-55),
    DeviceProfile(
        "watch", "Sim Watch", "heart rate, irregular; a new address after every connection",
        ("hr",), every_s=3.0, changes_address=True, rssi=-70,
    ),
    DeviceProfile(
        "pedals", "Sim Pedals", "power with cadence, 5 % above the trainers", ("power",),
        gain=1.05, every_s=0.5, rssi=-66,
    ),
    DeviceProfile(
        "slow-meter", "Sim Slow Meter", "power every 3 s, no cadence", ("power",),
        gain=1.05, every_s=3.0, crank=False,
    ),
    DeviceProfile("cadence-pod", "Sim Cadence", "cadence", ("cadence",), every_s=1.0, rssi=-72),
    DeviceProfile(
        "speed-pod", "Sim Speed", "a speed sensor: no use for it", ("cadence",),
        every_s=1.0, wheel=True, crank=False, rssi=-81,
    ),
    DeviceProfile(
        "combo-pod", "Sim Combo", "speed and cadence in one", ("cadence",), every_s=1.0, wheel=True
    ),
    DeviceProfile(
        "sleepy-pod", "Sim Sleepy", "cadence; falls asleep from second 20 to 40", ("cadence",),
        every_s=1.0, asleep_s=(20.0, 40.0),
    ),
)  # fmt: skip

BY_KEY = {profile.key: profile for profile in FLEET}


class _Turns:
    """Counts revolutions as sensors do: whole ones, and when the last was full."""

    def __init__(self) -> None:
        self._turned = 0.0
        self.count = 0
        self.at_s = 0.0

    def add(self, rpm: float, now_s: float) -> None:
        self._turned += rpm / 60 * TICK_S
        if int(self._turned) > self.count:
            self.count = int(self._turned)
            self.at_s = now_s - (self._turned - self.count) / (rpm / 60)


@dataclass(eq=False)
class _Device:
    profile: DeviceProfile
    client: SimulatedClient | None = None
    in_control: bool = False
    frozen: bool = False
    written_at: float = float("-inf")
    # Set by tests: out of range, or its battery is empty.
    gone: bool = False
    renamed: int = 0
    requests: list[bytes] = field(default_factory=list)

    @property
    def address(self) -> str:
        suffix = f"-{self.renamed}" if self.renamed else ""
        return f"simulated-{self.profile.key}{suffix}"


class SimulatedFleet:
    """Devices in range, with the interface `sensors.ble` has for real ones."""

    def __init__(self, rider: SimulatedRider, profiles: Sequence[DeviceProfile] = FLEET) -> None:
        self.rider = rider
        rider.trainer.controlled = False
        self.devices = {profile.key: _Device(profile) for profile in profiles}
        self.time_s = 0.0
        self._cranks = _Turns()
        self._wheel = _Turns()
        self._last: dict[str, dict] = {}

    # ---- time ----------------------------------------------------------------

    async def run(self) -> None:
        """Play the ride in real time, whether or not anything is connected."""
        log.warning("telemetry_is_simulated", seed=self.rider.seed, devices=list(self.devices))
        loop = asyncio.get_running_loop()
        next_tick = loop.time()
        while True:
            self.tick()
            next_tick = max(next_tick + sim.PERIOD_S, loop.time())
            await asyncio.sleep(next_tick - loop.time())

    def tick(self) -> None:
        """`TICK_S` of the ride."""
        self._last |= {r["service"]: r for r in self.rider.advance(TICK_S)}
        self.time_s += TICK_S
        self._cranks.add(self._last["trainer"]["instantaneous_cadence_rpm"], self.time_s)
        self._wheel.add(
            self._last["trainer"]["instantaneous_speed_kmh"] / 3.6 / 2.1 * 60, self.time_s
        )
        for device in self.devices.values():
            client = device.client
            if client is None:
                continue
            if self._asleep(device):
                client.drop()
            elif not device.frozen:
                self._misbehave(device, client)
                if self._due(device.profile.every_s):
                    self._send(device.profile, client)

    def _due(self, every_s: float) -> bool:
        return self.time_s % every_s < TICK_S / 2

    def _asleep(self, device: _Device) -> bool:
        asleep = device.profile.asleep_s
        return device.gone or (asleep is not None and asleep[0] <= self.time_s < asleep[1])

    def _misbehave(self, device: _Device, client: SimulatedClient) -> None:
        p, trainer = device.profile, self.rider.trainer
        if not device.in_control:
            return
        if p.loses_control_every_s and self._due(p.loses_control_every_s):
            self.take_control_away(p.key, notify=self._due(2 * p.loses_control_every_s))
        if p.changed_by_buttons_every_s and self._due(p.changed_by_buttons_every_s):
            trainer.erg_watts = 333
            client.notify(fc.STATUS_UUID, b"\x08" + (333).to_bytes(2, "little"))

    # ---- what tests do to them -------------------------------------------------

    def drop(self, key: str) -> None:
        """The connection is lost; the device can be connected again at once."""
        self.devices[key].client.drop()

    def take_control_away(self, key: str, *, notify: bool) -> None:
        device = self.devices[key]
        device.in_control = False
        if notify:
            device.client.notify(fc.STATUS_UUID, b"\xff")

    # ---- data --------------------------------------------------------------------

    def _send(self, p: DeviceProfile, client: SimulatedClient) -> None:
        reading = self._last["trainer"]
        watts = round(reading["instantaneous_power_w"] * p.gain)
        rpm = reading["instantaneous_cadence_rpm"]
        if p.fake_cadence_rpm is not None:
            rpm = p.fake_cadence_rpm
        cranks = self._cranks if p.crank else None
        wheel = self._wheel if p.wheel else None
        data = {
            "power": lambda: [_cycling_power(watts, wheel, cranks)],
            "cadence": lambda: [_speed_cadence(wheel, cranks)],
            "trainer": lambda: _bike_data(
                p, watts, rpm if p.cadence else None, reading["instantaneous_speed_kmh"]
            ),
            "hr": lambda: [bytes([0, self._last["hr"]["bpm"]])] if "hr" in self._last else [],
        }
        for service in p.services:
            for raw in data[service]():
                client.notify(ble._SERVICE_REGISTRY[service][0], raw)

    # ---- the radio -----------------------------------------------------------------

    @asynccontextmanager
    async def scanning(self, on_found: Callable[[ScanResult], None]) -> AsyncIterator[None]:
        async def advertise() -> None:
            while True:
                for device in self.devices.values():
                    # Like most, they stop advertising while connected.
                    if device.client is None and not self._asleep(device):
                        p = device.profile
                        services = sorted(p.advertises or p.services)
                        on_found(ScanResult(device.address, p.name, p.rssi, services))
                await asyncio.sleep(1)

        task = asyncio.create_task(advertise(), name="simulated-advertising")
        try:
            yield
        finally:
            task.cancel()

    async def stream_device(
        self,
        target: str,
        services: Collection[ServiceKey],
        on_reading: Callable[[dict], Awaitable[None] | None],
        *,
        on_status: Callable[[LinkStatus], None],
        control: TrainerControl | None = None,
    ) -> None:
        await ble.stream_device(
            target,
            services,
            on_reading,
            on_status=on_status,
            control=control,
            client_type=lambda address, disconnected_callback: SimulatedClient(
                self, address, disconnected_callback
            ),
        )

    def reach(self, address: str) -> _Device:
        for device in self.devices.values():
            if device.address == address and device.client is None and not self._asleep(device):
                return device
        raise BleakDeviceNotFoundError(address, f"Device with address {address} was not found.")


class SimulatedClient:
    """The part of `BleakClient` that `sensors` uses, connected to one of the fleet."""

    def __init__(
        self,
        fleet: SimulatedFleet,
        address: str,
        disconnected_callback: Callable[[SimulatedClient], None],
    ) -> None:
        self._fleet = fleet
        self._address = address
        self._on_disconnect = disconnected_callback
        self._callbacks: dict[str, Callable[[object, bytearray], None]] = {}
        self._answering = False
        self.services = SimpleNamespace(get_characteristic=self._get_characteristic)

    async def __aenter__(self) -> SimulatedClient:
        await asyncio.sleep(CONNECT_S)
        self._device = self._fleet.reach(self._address)
        self._device.client = self
        self._device.in_control = self._device.frozen = False
        self._device.written_at = float("-inf")
        self._offered = _characteristics(self._device.profile)
        return self

    async def __aexit__(self, *_exc: object) -> None:
        if self.is_connected:
            self._disconnected()

    @property
    def is_connected(self) -> bool:
        return self._device.client is self

    def drop(self) -> None:
        self._disconnected()
        self._on_disconnect(self)

    def _disconnected(self) -> None:
        # Many real ones keep their resistance, so this does too.
        self._device.client = None
        self._device.in_control = False
        self._fleet.rider.trainer.controlled = False
        if self._device.profile.changes_address:
            self._device.renamed += 1

    # ---- characteristics -------------------------------------------------------

    def notify(self, uuid: str, raw: bytes) -> None:
        if uuid in self._callbacks:
            self._callbacks[uuid](None, bytearray(raw))

    def _get_characteristic(self, uuid: str) -> str | None:
        return uuid if uuid in self._offered else None

    async def start_notify(self, uuid: str, callback: Callable[[object, bytearray], None]) -> None:
        self._require(uuid)
        self._callbacks[uuid] = callback

    async def stop_notify(self, uuid: str) -> None:
        self._callbacks.pop(uuid, None)

    async def read_gatt_char(self, uuid: str) -> bytearray:
        self._require(uuid)
        return bytearray(self._offered[uuid])

    async def write_gatt_char(self, uuid: str, data: bytes, response: bool) -> None:
        self._require(uuid)
        device, p = self._device, self._device.profile
        now = asyncio.get_running_loop().time()
        since, device.written_at = now - device.written_at, now
        if p.hangs_up_below_s is not None and since < p.hangs_up_below_s:
            self.drop()
            raise BleakError("Not connected")
        if self._answering:
            raise BleakError("Procedure Already In Progress")
        device.requests.append(bytes(data))
        result = self._carry_out(bytes(data))
        if p.answers and not device.frozen:
            self._answering = True
            answer = bytes([fc.OpCode.RESPONSE, data[0], result])
            asyncio.get_running_loop().call_later(p.answers_after_s, self._answer, answer)

    def _require(self, uuid: str) -> None:
        if not self.is_connected:
            raise BleakError("Not connected")
        if uuid not in self._offered:
            raise BleakError(f"Characteristic {uuid} was not found!")

    def _answer(self, answer: bytes) -> None:
        self._answering = False
        if self.is_connected:
            self.notify(fc.CONTROL_POINT_UUID, answer)

    def _carry_out(self, request: bytes) -> fc.ResultCode:
        device, p, trainer = self._device, self._device.profile, self._fleet.rider.trainer
        value = int.from_bytes(request[1:3], "little", signed=len(request) != 2)
        op_code = request[0]
        if op_code == fc.OpCode.REQUEST_CONTROL:
            device.frozen = p.freezes_when_asked
            if p.refuses_control:
                return fc.ResultCode.CONTROL_NOT_PERMITTED
            device.in_control = True
            trainer.controlled = p.gradient or p.level
        elif not device.in_control:
            return fc.ResultCode.CONTROL_NOT_PERMITTED
        elif op_code == fc.OpCode.RESET:
            trainer.release()
            device.in_control = False
        elif op_code == fc.OpCode.SET_TARGET_POWER and p.power:
            low, high, step = p.power_range or (0, 1000, 1)
            if not low <= value <= high or (value - low) % step:
                return fc.ResultCode.INVALID_PARAMETER
            trainer.erg_watts = value
        elif op_code == fc.OpCode.SET_TARGET_RESISTANCE and p.level:
            low, high, _step = p.level_range
            if len(request) != (2 if high <= 0xFF else 3) or not low <= value <= high:
                return fc.ResultCode.INVALID_PARAMETER
            trainer.gradient_pct = ((value - low) / (high - low) - LEVEL_WHEN_FLAT) / LEVEL_PER_PCT
            trainer.erg_watts = None
        elif op_code == fc.OpCode.SET_SIMULATION_PARAMETERS and p.gradient:
            pct = int.from_bytes(request[3:5], "little", signed=True) / 100
            too_steep = p.steepest_pct is not None and pct > p.steepest_pct
            too_low = p.steepest_descent_pct is not None and pct < p.steepest_descent_pct
            if too_steep or too_low:
                return fc.ResultCode.INVALID_PARAMETER
            trainer.gradient_pct = pct
            trainer.erg_watts = None
        elif op_code != fc.OpCode.START_OR_RESUME:
            return fc.ResultCode.OP_CODE_NOT_SUPPORTED
        return fc.ResultCode.SUCCESS


# ---------------------------------------------------------------------------
# Bytes
# ---------------------------------------------------------------------------


def _characteristics(p: DeviceProfile) -> dict[str, bytes]:
    """Everything the device offers, with what reading it returns."""
    out = {ble._SERVICE_REGISTRY[service][0]: b"" for service in p.services}
    if p.makers_protocol:
        out[ble._MAKERS_CONTROL[0]] = b""
    if "trainer" not in p.services or not p.control_point:
        return out
    out |= {fc.CONTROL_POINT_UUID: b"", fc.STATUS_UUID: b""}
    if not p.says_features:
        return out
    settings = p.level << 2 | p.power << 3 | p.gradient << 13
    out[fc.FEATURE_UUID] = bytes(4) + settings.to_bytes(4, "little")
    out[device_info.CHARACTERISTICS["model"]] = p.name.encode()
    out[device_info.CHARACTERISTICS["firmware"]] = b"1.0"
    if p.power and p.power_range:
        out[fc.SUPPORTED_POWER_RANGE_UUID] = _shorts(*p.power_range)
    if p.level:
        out[fc.SUPPORTED_RESISTANCE_RANGE_UUID] = _shorts(*p.level_range)
    return out


def _shorts(*values: int) -> bytes:
    return b"".join(v.to_bytes(2, "little", signed=True) for v in values)


def _bike_data(p: DeviceProfile, watts: int, rpm: float | None, kmh: float) -> list[bytes]:
    speed = round(kmh * 100).to_bytes(2, "little")
    flags, rest = 0x40, b""
    if rpm is not None:
        flags |= 0x04
        rest += round(rpm * 2).to_bytes(2, "little")
    if p.reports_level:
        flags |= 0x20
        rest += bytes([12])  # one byte, as the standard has it now
    rest += _shorts(watts)
    if p.split:
        return [(flags | 0x01).to_bytes(2, "little") + rest, bytes(2) + speed]
    if not p.speed:
        return [(flags | 0x01).to_bytes(2, "little") + rest]
    return [flags.to_bytes(2, "little") + speed + rest]


def _cycling_power(watts: int, wheel: _Turns | None, cranks: _Turns | None) -> bytes:
    flags, rest = 0, b""
    if wheel is not None:
        flags |= 0x10
        rest += _counted(wheel, 4, 2048)
    if cranks is not None:
        flags |= 0x20
        rest += _counted(cranks, 2, 1024)
    return flags.to_bytes(2, "little") + _shorts(watts) + rest


def _speed_cadence(wheel: _Turns | None, cranks: _Turns | None) -> bytes:
    flags, rest = 0, b""
    if wheel is not None:
        flags |= 0x01
        rest += _counted(wheel, 4, 1024)
    if cranks is not None:
        flags |= 0x02
        rest += _counted(cranks, 2, 1024)
    return bytes([flags]) + rest


def _counted(turns: _Turns, size: int, per_second: int) -> bytes:
    count = turns.count % (1 << 8 * size)
    return count.to_bytes(size, "little") + (round(turns.at_s * per_second) % 65536).to_bytes(
        2, "little"
    )
