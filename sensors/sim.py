"""Simulated devices — a fake smart trainer and heart-rate strap.

Emits readings in the same dict shape that `sensors.ble.stream` hands to its
callback, so everything downstream (fusion, staleness, decay) runs exactly as
it does with real hardware.

The ride itself, trainer and rider, is `sensors.sim_rider`: pure and
deterministic. Here is what plays it in real time (`stream`) and what puts the
two fake devices behind the interface the bridge uses for Bluetooth
(`SimulatedRadio`), so that they can be found, connected, controlled and
disconnected too.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Collection
from contextlib import asynccontextmanager, nullcontext

import structlog

from sensors.ble import LinkStatus, ScanResult, ServiceKey
from sensors.control import TrainerControl
from sensors.profiles import device_info
from sensors.profiles import ftms_control as fc
from sensors.sim_rider import (
    HR_ADDRESS,
    MAX_ERG_W,
    MIN_ERG_W,
    TICK_S,
    TRAINER_ADDRESS,
    SimulatedRider,
    SimulatedTrainer,
)

log = structlog.get_logger(__name__)


async def stream(
    rider: SimulatedRider,
    on_reading: Callable[[dict], Awaitable[None] | None],
    *,
    stop_event: asyncio.Event | None = None,
) -> None:
    """Play `rider` in real time, delivering each reading to `on_reading`.
    The simulated counterpart of `sensors.ble.stream`: runs until the task is
    cancelled or `stop_event` is set."""
    log.warning(
        "telemetry_is_simulated",
        seed=rider.seed,
        note="readings are generated, no real sensors are used",
    )
    if stop_event is None:
        stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    next_tick = loop.time()

    while not stop_event.is_set():
        for reading in rider.advance(TICK_S):
            log.debug("reading", **reading)
            result = on_reading(reading)
            if result is not None:
                await result

        # Fixed timeline, so work done per tick doesn't slow the ride. After a
        # long gap (laptop slept) carry on from now instead of catching up.
        next_tick = max(next_tick + PERIOD_S, loop.time())
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=next_tick - loop.time())
        except TimeoutError:
            pass


# How often the ride moves on, by `TICK_S`. Tests hurry it along.
PERIOD_S = TICK_S

# How long a simulated device takes to connect. Long enough to see it happen.
CONNECT_S = 0.5

# Like many real trainers, the fake one also offers its power and cadence
# through the separate profiles.
SIMULATED_DEVICES = (
    ScanResult(TRAINER_ADDRESS, "Simulated trainer", -52, ["cadence", "power", "trainer"]),
    ScanResult(HR_ADDRESS, "Simulated HR strap", -61, ["hr"]),
)


_CAPABILITIES = {
    device_info.CHARACTERISTICS["model"]: b"Simulated trainer",
    device_info.CHARACTERISTICS["firmware"]: b"1.0",
    device_info.CHARACTERISTICS["software"]: b"1.0",
    fc.FEATURE_UUID: bytes([0, 0, 0, 0, 0x08, 0x20, 0, 0]),  # ERG and simulation
    fc.SUPPORTED_POWER_RANGE_UUID: b"".join(
        value.to_bytes(2, "little", signed=True) for value in (MIN_ERG_W, MAX_ERG_W, 1)
    ),
}


class _SimulatedControlPoint:
    """The trainer's control point, behind the part of `BleakClient` that
    `TrainerControl` uses. Answers like a trainer that does what it is told."""

    def __init__(self, trainer: SimulatedTrainer) -> None:
        self._trainer = trainer
        self._indicate: Callable[[object, bytearray], None] | None = None
        self.services = self  # the one method it has is the one needed here
        self.is_connected = True

    def get_characteristic(self, uuid: str) -> str:
        return uuid

    async def start_notify(self, uuid: str, callback: Callable[[object, bytearray], None]) -> None:
        if uuid == fc.CONTROL_POINT_UUID:
            self._indicate = callback

    async def read_gatt_char(self, uuid: str) -> bytes:
        return _CAPABILITIES[uuid]

    async def write_gatt_char(self, _uuid: str, data: bytes, response: bool) -> None:
        result = self._carry_out(data)
        self._indicate(None, bytearray([fc.OpCode.RESPONSE, data[0], result]))

    def _carry_out(self, request: bytes) -> fc.ResultCode:
        trainer = self._trainer
        op_code = request[0]
        if op_code == fc.OpCode.REQUEST_CONTROL:
            trainer.controlled = True
        elif not trainer.controlled:
            return fc.ResultCode.CONTROL_NOT_PERMITTED
        elif op_code == fc.OpCode.SET_TARGET_POWER:
            watts = int.from_bytes(request[1:3], "little", signed=True)
            if not MIN_ERG_W <= watts <= MAX_ERG_W:
                return fc.ResultCode.INVALID_PARAMETER
            trainer.erg_watts = watts
        elif op_code == fc.OpCode.SET_SIMULATION_PARAMETERS:
            # The gradient only: like many trainers, it has its own idea of
            # wind and rolling resistance.
            trainer.gradient_pct = int.from_bytes(request[3:5], "little", signed=True) / 100
            trainer.erg_watts = None
        elif op_code != fc.OpCode.START_OR_RESUME:
            return fc.ResultCode.OP_CODE_NOT_SUPPORTED
        return fc.ResultCode.SUCCESS


class SimulatedRadio:
    """The simulated rider's devices, with the interface `sensors.ble` has for
    real ones. They are always in range and never fail."""

    def __init__(self, rider: SimulatedRider) -> None:
        self._rider = rider
        self._connected: dict[
            str, tuple[Collection[ServiceKey], Callable[[dict], Awaitable[None] | None]]
        ] = {}

    async def run(self) -> None:
        """Play the ride. It goes on whether or not anything is connected."""
        await stream(self._rider, self._deliver)

    @asynccontextmanager
    async def scanning(self, on_found: Callable[[ScanResult], None]) -> AsyncIterator[None]:
        async def advertise() -> None:
            while True:
                for device in SIMULATED_DEVICES:
                    on_found(device)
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
        on_status(LinkStatus("connecting"))
        await asyncio.sleep(CONNECT_S)
        entry = self._connected[target] = (services, on_reading)
        on_status(LinkStatus("connected"))
        try:
            point = _SimulatedControlPoint(self._rider.trainer)
            async with control.session(point) if control is not None else nullcontext():
                await asyncio.Future()  # until cancelled
        finally:
            if control is not None:
                self._rider.trainer.release()
            if self._connected.get(target) is entry:
                del self._connected[target]

    def _deliver(self, reading: dict) -> None:
        services, on_reading = self._connected.get(reading["address"], ((), None))
        for service in services:
            on_reading(_reading_for(service, reading))


def _reading_for(service: ServiceKey, reading: dict) -> dict:
    """What the device would report through another of its services."""
    common = {"address": reading["address"], "service": service}
    if service == "power":
        return {**common, "instantaneous_power_w": reading["instantaneous_power_w"]}
    if service == "cadence":
        return {**common, "rpm": reading["instantaneous_cadence_rpm"]}
    return reading
