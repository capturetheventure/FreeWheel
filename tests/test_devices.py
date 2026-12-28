"""`bridge.devices.DeviceManager` on top of the real `sensors.ble`, with bleak
replaced by fakes, and the file that remembers its devices."""

from __future__ import annotations

import asyncio

import pytest
from bleak.exc import (
    BleakBluetoothNotAvailableError,
    BleakBluetoothNotAvailableReason,
    BleakDeviceNotFoundError,
)

from bridge import devices as devices_module
from bridge.devices import DeviceManager, DeviceRequestError
from bridge.messages import DiscoveredDevice
from bridge.pairings import Pairing, PairingFileError, PairingStore, from_devices_file
from sensors import ble
from sensors.control import TargetPower, TrainerControl
from tests.fake_bluetooth import FakeBluetooth
from tests.fake_trainer import sim_bytes

ALL = {"trainer", "power", "cadence"}


async def until(condition) -> None:
    async with asyncio.timeout(2):
        while True:
            if condition():
                return
            await asyncio.sleep(0.001)


@pytest.fixture
def bluetooth(monkeypatch) -> FakeBluetooth:
    fake = FakeBluetooth(monkeypatch)
    fake.add("HR", "Strap", {"hr"})
    fake.add("T1", "Trainer one", ALL)
    fake.add("T2", "Trainer two", ALL)
    return fake


@pytest.fixture
def store(tmp_path) -> PairingStore:
    return PairingStore(tmp_path / "data" / "paired.json")


@pytest.fixture
async def make(bluetooth, store):
    managers = []

    def make() -> DeviceManager:
        readings: list[dict] = []
        released: list[str] = []
        manager = DeviceManager(
            ble,
            readings.append,
            control=TrainerControl(),
            on_released=released.append,
            store=store,
        )
        manager.readings, manager.released = readings, released
        managers.append(manager)
        manager.restore(store.load())
        return manager

    yield make
    for manager in managers:
        await manager.close()


@pytest.fixture
async def manager(make) -> DeviceManager:
    """Has just found all three devices."""
    manager = make()
    await scan(manager)
    manager.stop_scan()
    return manager


class _Errors(list):
    async def __call__(self, reason: str) -> None:
        self.append(reason)


async def scan(manager: DeviceManager, duration_s: float = 60) -> _Errors:
    errors = _Errors()
    manager.start_scan(duration_s, errors)
    await until(lambda: manager.snapshot().scanning or errors)
    await asyncio.sleep(0)  # let what it found arrive
    await asyncio.sleep(0)
    return errors


def get(manager: DeviceManager, address: str) -> DiscoveredDevice | None:
    return next((d for d in manager.snapshot().devices if d.id == address), None)


async def connected(manager: DeviceManager, *addresses: str) -> None:
    await until(lambda: all(get(manager, a).state == "connected" for a in addresses))


class TestScanning:
    async def test_stops_when_asked_and_keeps_the_list(self, bluetooth, manager):
        await until(lambda: bluetooth.scanners == 0)
        assert manager.snapshot().scanning is False
        assert [d.id for d in manager.snapshot().devices] == ["HR", "T1", "T2"]
        assert all(d.state == "available" for d in manager.snapshot().devices)

    async def test_ends_by_itself(self, bluetooth, make):
        manager = make()
        await scan(manager, 0.03)
        assert bluetooth.scanners == 1
        manager.changed.clear()
        await until(lambda: not manager.snapshot().scanning)
        assert bluetooth.scanners == 0
        assert manager.changed.is_set()

    async def test_asking_again_extends_the_same_scan(self, bluetooth, make):
        manager = make()
        await scan(manager, 0.03)
        manager.start_scan(60, _Errors())
        await asyncio.sleep(0.06)
        assert manager.snapshot().scanning
        assert bluetooth.scanners == 1

    async def test_stop_then_start_at_once(self, bluetooth, manager):
        await scan(manager)
        manager.stop_scan()
        await scan(manager)
        assert bluetooth.scanners == 1

    async def test_stop_while_still_starting(self, bluetooth, make, monkeypatch):
        original = ble.BleakScanner

        def slow_scanner(callback):
            scanner = original(callback)
            start = scanner.start

            async def slow_start():
                await start()
                await asyncio.sleep(60)

            scanner.start = slow_start
            return scanner

        monkeypatch.setattr(ble, "BleakScanner", slow_scanner)
        manager = make()
        manager.start_scan(60, _Errors())
        await until(lambda: bluetooth.scanners == 1)
        manager.stop_scan()
        await until(lambda: bluetooth.scanners == 0)

    async def test_bluetooth_off_is_reported_and_scanning_can_be_retried(self, bluetooth, make):
        manager = make()
        bluetooth.turn_off()
        errors = await scan(manager)
        assert errors == ["Bluetooth is turned off. Turn it on."]
        assert manager.snapshot().scanning is False
        bluetooth._error = None
        assert await scan(manager) == []

    async def test_silent_devices_disappear_unless_in_use(self, bluetooth, manager, monkeypatch):
        manager.connect("HR", "heart_rate")
        monkeypatch.setattr(devices_module, "FOUND_EXPIRY_S", 0.02)
        await scan(manager, 0.05)
        await until(lambda: not manager.snapshot().scanning)
        assert [d.id for d in manager.snapshot().devices] == ["HR"]

    async def test_only_visible_changes_are_announced(self, bluetooth, make):
        manager = make()
        await scan(manager)
        manager.changed.clear()
        bluetooth.advertise("HR", rssi=-62)
        await asyncio.sleep(0.005)
        assert not manager.changed.is_set()
        bluetooth.advertise("HR", rssi=-70)
        await until(manager.changed.is_set)
        assert get(manager, "HR").rssi == -70

    async def test_partial_advertisements_add_up(self, bluetooth, make):
        bluetooth.devices.clear()
        bluetooth.add("X", None, set())
        manager = make()
        await scan(manager)
        assert manager.snapshot().devices == []  # not a cycling device
        bluetooth.advertise("X", services={"power"})
        bluetooth.advertise("X", services={"trainer"})
        await until(lambda: get(manager, "X") and len(get(manager, "X").roles) == 2)
        assert get(manager, "X").kind == "trainer"
        assert "X" in get(manager, "X").name


class TestConnecting:
    async def test_readings_arrive(self, bluetooth, manager):
        manager.connect("HR", "heart_rate")
        assert get(manager, "HR").state == "connecting"
        await connected(manager, "HR")
        bluetooth.devices["HR"].notify("hr", b"\x00\x8e")
        await until(lambda: manager.readings)
        assert manager.readings[0]["bpm"] == 142

    async def test_several_roles_share_one_connection(self, bluetooth, manager):
        trainer = bluetooth.devices["T1"]
        manager.connect("T1", "trainer")
        await connected(manager, "T1")
        manager.connect("T1", "power_meter")
        await connected(manager, "T1")
        assert get(manager, "T1").active_roles == ["trainer", "power_meter"]
        trainer.notify("power", b"\x00\x00\xc8\x00")
        trainer.notify_power_w(190)
        await until(lambda: len(manager.readings) == 2)
        assert [r["service"] for r in manager.readings] == ["power", "trainer"]

        manager.disconnect("T1", "trainer")
        await connected(manager, "T1")
        assert get(manager, "T1").active_roles == ["power_meter"]
        assert manager.released == ["trainer"]

    async def test_a_role_moves_to_the_new_device(self, bluetooth, manager):
        manager.connect("T1", "power_meter")
        await connected(manager, "T1")
        manager.connect("T2", "power_meter")
        await connected(manager, "T2")
        assert get(manager, "T1").state == "available"
        await until(lambda: not bluetooth.devices["T1"].connected)

    @pytest.mark.parametrize(
        ("address", "role", "message"),
        [
            ("nope", "trainer", "Unknown device"),
            ("HR", "trainer", "Strap can't be used as trainer"),
            ("HR", "speed", "speed is simulated"),
        ],
    )
    async def test_impossible_requests(self, manager, address, role, message):
        with pytest.raises(DeviceRequestError, match=message):
            manager.connect(address, role)

    async def test_disconnecting_an_unused_device_does_nothing(self, manager, store):
        manager.disconnect("HR")
        manager.disconnect("HR", "speed")
        assert manager.released == []
        assert not store.exists()

    async def test_readings_after_disconnecting_are_dropped(self, bluetooth, manager):
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")
        bluetooth.devices["HR"].notify("hr", b"\x00\x8e")  # queued, not delivered yet
        manager.disconnect("HR")
        await asyncio.sleep(0.01)
        assert manager.readings == []

    async def test_uses_the_scan_result_first_and_the_address_after_a_failure(
        self, bluetooth, manager
    ):
        bluetooth.devices["HR"].connect_error = TimeoutError()
        manager.connect("HR", "heart_rate")
        await until(lambda: len(bluetooth.targets) >= 2)
        assert bluetooth.targets[0].address == "HR"
        assert bluetooth.targets[1] == "HR"

    async def test_a_crash_in_a_link_is_visible(self, manager, monkeypatch):
        async def broken(*_args, **_kwargs):
            raise RuntimeError("boom")

        monkeypatch.setattr(ble, "stream_device", broken)
        manager.connect("HR", "heart_rate")
        await until(lambda: get(manager, "HR").state == "failed")
        assert "boom" in get(manager, "HR").error.message


class TestStates:
    async def test_lost_connection_comes_back(self, bluetooth, manager, monkeypatch):
        strap = bluetooth.devices["HR"]
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")
        strap.connect_error = BleakDeviceNotFoundError("HR")
        strap.drop_connection()
        await until(lambda: get(manager, "HR").error)
        # Out of range is not a failure: it needs patience, not action.
        assert get(manager, "HR").state == "reconnecting"
        assert get(manager, "HR").error.reason == "not_found"
        strap.connect_error = None
        await connected(manager, "HR")
        assert get(manager, "HR").error is None

    async def test_unexpected_errors_are_retried_too(self, bluetooth, manager):
        # bleak asserts and dereferences None when a link drops at the wrong
        # moment. That must not cost the rider the device for the rest of the ride.
        strap = bluetooth.devices["HR"]
        strap.connect_error = AssertionError()
        manager.connect("HR", "heart_rate")
        await until(lambda: get(manager, "HR").state == "failed")
        assert get(manager, "HR").error.reason == "connection_failed"
        strap.connect_error = None
        await connected(manager, "HR")

    async def test_bluetooth_switched_off_during_a_ride(self, bluetooth, manager):
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")
        bluetooth.turn_off()
        await until(lambda: get(manager, "HR").state == "failed")
        assert get(manager, "HR").error.reason == "bluetooth_off"
        bluetooth.devices["HR"].connect_error = None
        await connected(manager, "HR")

    @pytest.mark.parametrize(
        ("error", "reason"),
        [
            (TimeoutError(), "not_found"),
            (OSError("adapter on fire"), "connection_failed"),
            (
                BleakBluetoothNotAvailableError(
                    "no", BleakBluetoothNotAvailableReason.DENIED_BY_USER
                ),
                "bluetooth_denied",
            ),
            (
                BleakBluetoothNotAvailableError(
                    "no", BleakBluetoothNotAvailableReason.NO_BLUETOOTH
                ),
                "bluetooth_unavailable",
            ),
        ],
    )
    async def test_failure_says_why_and_leaves_others_alone(
        self, bluetooth, manager, error, reason
    ):
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")
        bluetooth.devices["T1"].connect_error = error
        manager.connect("T1", "trainer")
        await until(lambda: get(manager, "T1").state == "failed")
        assert get(manager, "T1").error.reason == reason
        assert get(manager, "HR").state == "connected"
        bluetooth.devices["HR"].notify("hr", b"\x00\x8e")
        await until(lambda: manager.readings)

    async def test_connecting_again_retries_at_once(self, bluetooth, manager, monkeypatch):
        monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 60)
        bluetooth.devices["HR"].connect_error = TimeoutError()
        manager.connect("HR", "heart_rate")
        await until(lambda: get(manager, "HR").state == "failed")
        bluetooth.devices["HR"].connect_error = None
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")

        manager.connect("HR", "heart_rate")  # and leaves a working connection alone
        await asyncio.sleep(0.01)
        assert bluetooth.devices["HR"].connections == 1

    async def test_device_without_the_promised_service(self, bluetooth, manager):
        bluetooth.devices["T1"].services = {"power"}
        manager.connect("T1", "power_meter")
        manager.connect("T1", "cadence")
        await connected(manager, "T1")
        assert get(manager, "T1").error.reason == "unsupported"
        assert get(manager, "T1").roles == ["power_meter"]

        manager.disconnect("T1", "power_meter")
        await until(lambda: get(manager, "T1").state == "failed")
        assert "cadence" in get(manager, "T1").error.message


class TestTrainerControl:
    async def test_control_follows_the_chosen_trainer(self, bluetooth, manager):
        one, two = bluetooth.devices["T1"], bluetooth.devices["T2"]
        control = manager._control
        manager.connect("T1", "trainer")
        await until(lambda: control.ready)
        await control.apply(TargetPower(220))
        manager.connect("T2", "trainer")
        await until(lambda: two.targets and control.ready)
        # The new one gets what the old one was doing, and only it gets more;
        # the old one is left on the flat.
        assert two.targets == [b"\x05\xdc\x00"]
        await control.apply(TargetPower(100))
        assert one.targets == [b"\x05\xdc\x00", sim_bytes(0.0)]
        assert not one.connected

    async def test_waits_until_the_old_trainer_is_released(self, bluetooth, manager, monkeypatch):
        overlaps = []
        active = 0
        original = TrainerControl._run

        async def run(self, client):
            nonlocal active
            active += 1
            overlaps.append(active)
            try:
                await original(self, client)
            finally:
                active -= 1

        monkeypatch.setattr(TrainerControl, "_run", run)
        for address in ("T1", "T2", "T1", "T2"):
            manager.connect(address, "trainer")
            await asyncio.sleep(0.005)
        await until(lambda: manager._control.ready)
        assert set(overlaps) == {1}
        assert get(manager, "T2").state == "connected"

    async def test_without_the_trainer_role_nothing_is_written(self, bluetooth, manager):
        manager.connect("T1", "power_meter")
        await connected(manager, "T1")
        await asyncio.sleep(0.01)
        assert bluetooth.devices["T1"].requests == []


class TestRemembering:
    async def test_restart_reconnects(self, bluetooth, manager, make, store):
        manager.connect("HR", "heart_rate")
        manager.connect("T1", "trainer")
        manager.connect("T1", "cadence")
        await manager.close()

        manager = make()
        await connected(manager, "HR", "T1")
        assert manager.snapshot().remembered
        assert get(manager, "HR").name == "Strap"
        assert get(manager, "T1").active_roles == ["trainer", "cadence"]
        assert get(manager, "T1").roles == ["trainer", "power_meter", "cadence"]
        assert get(manager, "T2") is None

    async def test_forgotten_devices_stay_forgotten(self, manager, make):
        manager.connect("HR", "heart_rate")
        manager.disconnect("HR")
        await manager.close()
        assert make().snapshot().devices == []

    async def test_failing_to_save_is_visible_but_not_fatal(self, manager, store):
        store.path.parent.write_text("a file where the folder should be")
        manager.connect("HR", "heart_rate")
        await connected(manager, "HR")
        assert manager.snapshot().remembered is False

    async def test_conflicting_roles_go_to_the_first(self, make, store):
        store.save(
            [
                Pairing(address="T1", roles=["trainer"], services=["trainer"]),
                Pairing(address="T2", roles=["trainer"], services=["trainer"]),
            ]
        )
        assert [d.id for d in make().snapshot().devices] == ["T1"]

    @pytest.mark.parametrize("content", ["", "{}", '{"version": 2, "devices": []}'])
    def test_unusable_file(self, store, content):
        store.path.parent.mkdir()
        store.path.write_text(content)
        with pytest.raises(PairingFileError, match="Delete the file"):
            store.load()

    def test_devices_file_entries_are_grouped_by_device(self):
        assert from_devices_file(
            [
                {"address": "aa", "service": "trainer"},
                {"address": "BB", "service": "hr", "name": "Strap"},
                {"address": "AA", "service": "power", "name": "Trainer"},
            ]
        ) == [
            Pairing(
                address="AA",
                name="Trainer",
                roles=["trainer", "power"],
                services=["trainer", "power"],
            ),
            Pairing(address="BB", name="Strap", roles=["hr"], services=["hr"]),
        ]
