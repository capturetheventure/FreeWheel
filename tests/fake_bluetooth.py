"""Several fake devices and a scanner, in place of bleak."""

from __future__ import annotations

from collections.abc import Callable
from types import SimpleNamespace

from bleak.exc import BleakBluetoothNotAvailableError, BleakBluetoothNotAvailableReason

from sensors import ble
from sensors.ble import CYCLING_SERVICE_UUIDS, ServiceKey
from tests.fake_trainer import FakeTrainer


class FakeBluetooth:
    def __init__(self, monkeypatch) -> None:
        self.devices: dict[str, FakeTrainer] = {}
        self.names: dict[str, str | None] = {}
        self.scanners = 0  # running right now
        self.targets: list[object] = []  # what each connection attempt was given
        self._scanner: _FakeScanner | None = None
        self._error: Exception | None = None
        monkeypatch.setattr(ble, "BleakClient", self._client)
        monkeypatch.setattr(ble, "BleakScanner", lambda callback: _FakeScanner(self, callback))
        monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 0.01)

    def add(self, address: str, name: str | None, services: set[ServiceKey]) -> FakeTrainer:
        device = self.devices[address] = FakeTrainer()
        device.services = services
        self.names[address] = name
        return device

    def turn_off(self) -> None:
        self._error = BleakBluetoothNotAvailableError(
            "off", BleakBluetoothNotAvailableReason.POWERED_OFF
        )
        for device in self.devices.values():
            device.connect_error = self._error
            if device.connected:
                device.drop_connection()

    def advertise(self, address: str, rssi: int = -60, services: set | None = None) -> None:
        """One advertisement, as the running scanner reports it."""
        services = self.devices[address].services if services is None else services
        self._scanner.callback(
            SimpleNamespace(address=address, name=self.names[address]),
            SimpleNamespace(
                local_name=None,
                rssi=rssi,
                service_data={},
                service_uuids=[u for u, key in CYCLING_SERVICE_UUIDS.items() if key in services],
            ),
        )

    def _client(self, target, disconnected_callback: Callable):
        self.targets.append(target)
        address = target if isinstance(target, str) else target.address
        return self.devices[address].client(address, disconnected_callback)


class _FakeScanner:
    def __init__(self, bluetooth: FakeBluetooth, callback: Callable) -> None:
        self.bluetooth = bluetooth
        self.callback = callback

    async def start(self) -> None:
        if self.bluetooth._error is not None:
            raise self.bluetooth._error
        self.bluetooth.scanners += 1
        self.bluetooth._scanner = self
        for address in self.bluetooth.devices:
            self.bluetooth.advertise(address)

    async def stop(self) -> None:
        self.bluetooth.scanners -= 1
