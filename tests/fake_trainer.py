"""An FTMS trainer that lives in memory, behind the part of `BleakClient` we use.

Patch it in with `monkeypatch.setattr(sensors.ble, "BleakClient", trainer.client)`.
It enforces the spec rules a real trainer does: no write without indications
enabled, no target without control, one request at a time.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from types import SimpleNamespace

from bleak.exc import BleakError

from sensors.ble import _SERVICE_REGISTRY, ServiceKey
from sensors.profiles import ftms
from sensors.profiles import ftms_control as fc

SILENT = None  # accept the write, never answer


def sim_bytes(gradient_pct: float) -> bytes:
    return (
        b"\x11\x00\x00" + round(gradient_pct * 100).to_bytes(2, "little", signed=True) + b"\x28\x33"
    )


class FakeTrainer:
    def __init__(self) -> None:
        # Result code per op code. Missing means success.
        self.answers: dict[int, int | None] = {}
        # Sent before the real answer, e.g. a malformed or stray indication.
        self.noise: list[bytes] = []
        self.has_control_point = True
        # Raised by the next attempts to subscribe to the control point.
        self.subscribe_errors: list[Exception] = []
        self.services: set[ServiceKey] = {"trainer"}
        # Raised by every connection attempt while set.
        self.connect_error: Exception | None = None
        # Refuses more, as an invalid parameter.
        self.steepest_pct: float | None = None
        self.readable = {
            fc.FEATURE_UUID: bytes([0, 0, 0, 0, 0x08, 0x20, 0, 0]),
            fc.SUPPORTED_POWER_RANGE_UUID: bytes([0, 0, 0x20, 0x03, 1, 0]),  # 0-800 W
        }
        self.read_error: Exception | None = None
        self.reads_hang = False
        self.requests: list[bytes] = []  # everything written, all connections
        self.connections = 0
        self.in_control = False
        self._client: _FakeClient | None = None
        self._seen = 0

    def client(self, _address: str, disconnected_callback: Callable) -> _FakeClient:
        return _FakeClient(self, disconnected_callback)

    @property
    def targets(self) -> list[bytes]:
        return [r for r in self.requests if r[0] in (0x05, 0x11)]

    async def wait_for(self, request: bytes) -> None:
        """Until `request` is written, looking only at what came after the
        previous `wait_for` match."""
        async with asyncio.timeout(2):
            while True:
                if request in self.requests[self._seen :]:
                    break
                await asyncio.sleep(0.001)
        self._seen = self.requests.index(request, self._seen) + 1

    def drop_connection(self) -> None:
        client, self._client = self._client, None
        self.in_control = False
        client.on_disconnect(client)

    def take_control_away(self, *, notify: bool) -> None:
        self.in_control = False
        if notify:
            self._client.callbacks[fc.STATUS_UUID](None, bytearray(b"\xff"))

    def report(self, status: bytes) -> None:
        self._client.callbacks[fc.STATUS_UUID](None, bytearray(status))

    @property
    def connected(self) -> bool:
        return self._client is not None

    def notify(self, service: ServiceKey, raw: bytes) -> None:
        self._client.callbacks[_SERVICE_REGISTRY[service][0]](None, bytearray(raw))

    def notify_speed_kmh(self, kmh: float) -> None:
        raw = b"\x00\x00" + round(kmh * 100).to_bytes(2, "little")
        self._client.callbacks[ftms.CHARACTERISTIC_UUID](None, bytearray(raw))

    def notify_power_w(self, watts: int) -> None:
        # Flags 0x0041: no speed field (bit 0 set), instantaneous power present.
        raw = b"\x41\x00" + watts.to_bytes(2, "little", signed=True)
        self._client.callbacks[ftms.CHARACTERISTIC_UUID](None, bytearray(raw))


class _FakeClient:
    def __init__(self, trainer: FakeTrainer, on_disconnect: Callable) -> None:
        self.trainer = trainer
        self.on_disconnect = on_disconnect
        self.callbacks: dict[str, Callable] = {}
        self.busy = False
        self.services = SimpleNamespace(get_characteristic=self._get_characteristic)

    async def __aenter__(self) -> _FakeClient:
        if self.trainer.connect_error is not None:
            raise self.trainer.connect_error
        self.trainer.connections += 1
        self.trainer._client = self
        return self

    async def __aexit__(self, *_exc: object) -> None:
        self.trainer.in_control = False
        if self.trainer._client is self:
            self.trainer._client = None

    @property
    def is_connected(self) -> bool:
        return self.trainer._client is self

    def _get_characteristic(self, uuid: str) -> object | None:
        if uuid == fc.CONTROL_POINT_UUID and not self.trainer.has_control_point:
            return None
        for service, (char_uuid, _parser) in _SERVICE_REGISTRY.items():
            if uuid == char_uuid and service not in self.trainer.services:
                return None
        return object()

    async def start_notify(self, uuid: str, callback: Callable) -> None:
        # Like bleak on macOS: a failed attempt leaves the callback behind, and
        # a second one is an error until `stop_notify`.
        if uuid in self.callbacks:
            raise ValueError("Characteristic notifications already started")
        self.callbacks[uuid] = callback
        if uuid == fc.CONTROL_POINT_UUID and self.trainer.subscribe_errors:
            raise self.trainer.subscribe_errors.pop(0)

    async def stop_notify(self, uuid: str) -> None:
        del self.callbacks[uuid]

    async def read_gatt_char(self, uuid: str) -> bytearray:
        if self.trainer.reads_hang:
            await asyncio.Future()
        if self.trainer.read_error is not None:
            raise self.trainer.read_error
        if uuid not in self.trainer.readable:
            raise BleakError(f"Characteristic {uuid} was not found!")
        return bytearray(self.trainer.readable[uuid])

    async def write_gatt_char(self, uuid: str, data: bytes, response: bool) -> None:
        assert uuid == fc.CONTROL_POINT_UUID
        assert response, "the spec requires write-with-response"
        if self.trainer._client is not self:
            raise BleakError("Not connected")
        if uuid not in self.callbacks:
            raise BleakError("Client Characteristic Configuration Descriptor Improperly Configured")
        if self.busy:
            raise BleakError("Procedure Already In Progress")
        self.busy = True
        self.trainer.requests.append(bytes(data))
        asyncio.get_running_loop().call_later(0.001, self._answer, data[0], data)

    def _answer(self, op_code: int, request: bytes) -> None:
        trainer = self.trainer
        result = trainer.answers.get(op_code, 0x01)
        if result is SILENT:
            self.busy = False  # it forgot about the request altogether
            return
        if op_code == 0x00:
            trainer.in_control = result == 0x01
        elif not trainer.in_control:
            result = 0x05
        elif op_code == 0x11 and trainer.steepest_pct is not None:
            if int.from_bytes(request[3:5], "little", signed=True) / 100 > trainer.steepest_pct:
                result = 0x03
        indicate = self.callbacks[fc.CONTROL_POINT_UUID]
        for raw in trainer.noise:
            indicate(None, bytearray(raw))
        self.busy = False
        indicate(None, bytearray([0x80, op_code, result]))
