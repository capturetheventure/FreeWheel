"""Rides on every simulated device: what the bridge makes of hardware that isn't the
one FreeWheel was first ridden on.

All of the bridge between radio and telemetry is the real one. Ride time runs as fast
as it can: `Bench.pass_time` moves the clock on tick by tick.
"""

from __future__ import annotations

import asyncio
import contextlib
from dataclasses import replace

import pytest

from bridge import devices as devices_module
from bridge import trainer as bridge_trainer
from bridge.autopause import AutoPause
from bridge.devices import DeviceManager
from bridge.pairings import PairingStore
from bridge.session import RideSession
from bridge.sim_road import SimulatedRoad
from bridge.state import FusedState
from bridge.trainer import NO_GEARS, TrainerDriver
from bridge.workout_player import WorkoutPlayer
from routes import build_route
from routes.gpx import TrackPoint
from sensors import ble, sim_fleet
from sensors import control as control_module
from sensors.control import TrainerControl
from sensors.profiles import ftms_control as fc
from sensors.sim_fleet import BY_KEY, FLEET, SimulatedFleet
from sensors.sim_rider import TICK_S, SimulatedRider
from workouts import Segment, Workout

TRAINERS = [p.key for p in FLEET if "trainer" in p.services]
CONTROLLABLE = [k for k in TRAINERS if BY_KEY[k].control_point and k not in ("taken", "bike")]
FEELS_ROAD = [k for k in CONTROLLABLE if k != "erg-only"]
HOLDS_POWER = [k for k in CONTROLLABLE if k != "levels"]
CLIMB_PCT = 5.0


@pytest.fixture(autouse=True)
def hurry(monkeypatch, request):
    monkeypatch.setattr(sim_fleet, "CONNECT_S", 0)
    monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 0.01)
    monkeypatch.setattr(ble, "_RECONNECT_MAX_S", 0.02)
    # Well above the answer of the slow one: a timer on Windows can be 15 ms late, twice.
    # Not for the others: one that never answers would take longer than a test waits.
    patience_s = 0.1 if "slow" in request.node.name else 0.03
    monkeypatch.setattr(control_module, "RESPONSE_TIMEOUT_S", patience_s)
    monkeypatch.setattr(control_module, "SETUP_TIMEOUT_S", patience_s)
    monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 0.01)
    monkeypatch.setattr(control_module, "RETRY_MAX_S", 0.02)
    monkeypatch.setattr(control_module, "SECOND_TRY_S", 0.001)
    monkeypatch.setattr(control_module, "ECHO_S", 0)
    monkeypatch.setattr(control_module, "OVERRULE_S", 0.05)
    monkeypatch.setattr(control_module, "SLOW_PACE_S", 0.02)
    monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.004)
    monkeypatch.setattr(bridge_trainer, "MIN_PERIOD_S", 0.002)
    for key, quicker in (
        ("slow", {"answers_after_s": 0.01}),
        ("hangs-up", {"hangs_up_below_s": 0.015}),
    ):
        monkeypatch.setitem(BY_KEY, key, replace(BY_KEY[key], **quicker))


class Bench:
    """A bridge without its WebSocket, and a rider."""

    def __init__(self, store: PairingStore, *keys: str) -> None:
        self.rider = SimulatedRider(seed=1, warmup_s=0)
        self.fleet = SimulatedFleet(self.rider, [BY_KEY[key] for key in keys])
        self.now = 1000.0
        # Flat, a climb, flat.
        self.state = FusedState(route=_course())
        self.session = RideSession(self.state, store.path.parent / "rides")
        self.control = TrainerControl()
        self.overruled = 0
        self.control.on_overruled = self._count_overruled
        self.driver = TrainerDriver(self.state, self.control, ride=lambda: self.session.state)
        self.rider.road = SimulatedRoad(self.state, self.driver)
        self.auto = AutoPause(self.state, self.session, lambda: self.driver.holds_power)
        self.player = WorkoutPlayer()
        self.refusals: list[str] = []
        self.powers: list[float] = []
        self.manager = DeviceManager(
            self.fleet,
            lambda reading: self.state.ingest(reading, now=self.now),
            control=self.control,
            store=store,
        )
        self.manager.restore(store.load())
        self.task = asyncio.create_task(self.driver.run())

    def _count_overruled(self) -> None:
        self.overruled += 1

    async def close(self) -> None:
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)
        await self.manager.close()
        if self.session.state != "not_started":
            self.session.stop(save=False, now=self.now)

    async def report(self, reason: str) -> None:
        self.refusals.append(reason)

    async def tick(self) -> None:
        self.now += TICK_S
        self.fleet.tick()
        for _ in range(4):
            await asyncio.sleep(0)
        self.state.advance(self.now)
        self.session.tick(now=self.now)
        if self.player.running:
            self.player.advance(self.state.ride_time_s, self.power_w)
            self.driver.hold_for_workout(self.player.target_w, self.refusals.append)
        self.auto.tick(now=self.now)
        self.powers.append(self.power_w)
        await asyncio.sleep(0.0005)

    async def pass_time(self, seconds: float) -> None:
        for _ in range(round(seconds / TICK_S)):
            await self.tick()

    async def until(self, condition, seconds: float = 300) -> None:
        for _ in range(round(seconds / TICK_S)):
            if condition():
                return
            await self.tick()
        raise AssertionError("it never happened")

    async def find(self) -> None:
        self.manager.start_scan(60, self.report)
        await asyncio.sleep(0.01)
        self.manager.stop_scan()

    def id(self, key: str) -> str:
        return self.fleet.devices[key].address

    async def use(self, key: str, *roles: str) -> None:
        for role in roles:
            self.manager.connect(self.id(key), role)
        await self.until(lambda: self.shown(key).state == "connected")

    def shown(self, key: str):
        return next(d for d in self.manager.snapshot().devices if d.id == self.id(key))

    def start(self) -> None:
        self.session.start(75, 8, now=self.now)
        self.driver.ride_started()

    async def go_to(self, metres: float) -> None:
        self.state.distance_m = metres
        await self.pass_time(5)

    @property
    def telemetry(self) -> dict:
        return self.state.snapshot(0, self.now)

    @property
    def power_w(self) -> float:
        return self.telemetry["power_w"]

    def sent(self, key: str, op_code: int) -> list[bytes]:
        return [r for r in self.fleet.devices[key].requests if r[0] == op_code]

    @property
    def trainer(self):
        return self.rider.trainer


def _course():
    heights = [100.0 + max(0, min(2000, m - 5000)) * CLIMB_PCT / 100 for m in range(0, 20001, 100)]
    track = [TrackPoint(0.0, i * 100 / 111_320, height) for i, height in enumerate(heights)]
    return build_route(track, id="test", name="Test")


@pytest.fixture
async def bench(tmp_path):
    benches = []

    def make(*keys: str) -> Bench:
        benches.append(Bench(PairingStore(tmp_path / "data" / "paired.json"), *keys))
        return benches[-1]

    yield make
    for made in benches:
        await made.close()


@pytest.fixture
async def on_trainer(bench):
    async def make(key: str) -> Bench:
        b = bench(key)
        await b.find()
        await b.use(key, "trainer")
        if key in CONTROLLABLE:
            await b.until(lambda: b.control.ready)
        return b

    return make


class TestFreshStart:
    async def test_nothing_is_connected_that_nobody_chose(self, bench):
        b = bench(*BY_KEY)
        await b.find()
        await b.pass_time(5)
        shown = b.manager.snapshot().devices
        assert len(shown) == len(FLEET)
        assert all(d.state == "available" and not d.active_roles for d in shown)
        assert all(device.client is None for device in b.fleet.devices.values())
        assert not b.manager._store.exists()

    async def test_two_of_the_same_name_can_be_told_apart(self, bench):
        b = bench("full", "twin", "strap")
        await b.find()
        names = [d.name for d in b.manager.snapshot().devices]
        assert names == ["Sim Trainer (-full)", "Sim Trainer (-twin)", "Sim Strap"]

    async def test_swapping_trainers_lets_the_first_one_go(self, on_trainer):
        b = await on_trainer("full")
        b.fleet.devices["erg-only"] = sim_fleet._Device(BY_KEY["erg-only"])
        b.start()
        await b.until(lambda: b.driver.snapshot().road == "gradient")
        await b.find()
        await b.use("erg-only", "trainer")
        await b.until(lambda: b.driver.snapshot().road == "none")
        assert b.shown("full").active_roles == []
        assert b.fleet.devices["full"].client is None


class TestEveryTrainer:
    @pytest.mark.parametrize("key", TRAINERS)
    async def test_course(self, on_trainer, key):
        """The ride goes on whatever the trainer can do, and hills are felt if possible."""
        b = await on_trainer(key)
        b.start()
        await b.pass_time(40)
        assert b.telemetry["speed_mps"] > 4
        assert b.state.distance_m > 100
        await b.go_to(5500)
        await b.pass_time(10)
        assert b.telemetry["gradient_pct"] == pytest.approx(CLIMB_PCT, abs=0.2)
        state = b.driver.snapshot()
        assert state.controllable == (key in CONTROLLABLE)
        if key in FEELS_ROAD:
            assert state.road == ("level" if key == "levels" else "gradient")
            # The rider shifts down and up again, so it isn't the 5 % all the time.
            await b.until(lambda: b.trainer.gradient_pct > 2)
        else:
            assert state.road in (None, "none")
            assert b.trainer.gradient_pct == 0
            assert not b.sent(key, fc.OpCode.SET_SIMULATION_PARAMETERS)

    @pytest.mark.parametrize("key", TRAINERS)
    async def test_erg(self, on_trainer, key):
        b = await on_trainer(key)
        b.start()
        await b.pass_time(5)
        b.driver.request_erg(230, b.report)
        if key not in HOLDS_POWER:
            await b.until(lambda: b.refusals)
            assert b.driver.snapshot().mode == "sim"
            return
        await b.until(lambda: b.driver.snapshot().erg_applied_watts == 230)
        await b.until(lambda: b.trainer.erg_watts == 230)
        await b.until(lambda: abs(b.power_w - 230) < 25)
        # And back to the road, or to whatever the trainer does by itself.
        b.driver.follow_gradient()
        await b.until(lambda: b.trainer.erg_watts is None)
        await b.until(lambda: b.control.ready)
        assert b.driver.snapshot().mode == "sim"

    @pytest.mark.parametrize("key", TRAINERS)
    async def test_workout(self, on_trainer, key):
        b = await on_trainer(key)
        b.player.choose(
            Workout(
                id="w",
                name="W",
                segments=(
                    Segment("steady", 15, 0.8, 0.8),
                    Segment("free", 10),
                    Segment("steady", 15, 1.1, 1.1),
                ),
            )
        )
        b.start()
        b.player.start(200)
        await b.pass_time(12)
        if key in HOLDS_POWER:
            await b.until(lambda: b.trainer.erg_watts == 160, 2)
            assert not b.refusals
        await b.until(lambda: b.player.snapshot().segment == 1, 10)
        await b.until(lambda: b.trainer.erg_watts is None, 8)
        await b.until(lambda: not b.player.running)
        await b.until(lambda: b.trainer.erg_watts is None)
        assert b.player.result().completed
        if key == "levels":
            assert len(b.refusals) == 1  # told once, not at every target
            assert "hold a power" in b.refusals[0]

    @pytest.mark.parametrize("key", TRAINERS)
    async def test_auto_pause(self, on_trainer, key):
        b = await on_trainer(key)
        b.start()
        await b.pass_time(20)
        assert not b.session.auto_paused
        b.rider.resting = True
        await b.until(lambda: b.session.auto_paused, 60)
        await b.pass_time(15)
        assert b.session.auto_paused  # nor does it go on by itself
        b.rider.resting = False
        await b.until(lambda: b.session.state == "riding", 60)

    @pytest.mark.parametrize("key", CONTROLLABLE)
    async def test_reconnect(self, on_trainer, key):
        """Control is asked for again, and what is due by then is set."""
        b = await on_trainer(key)
        b.start()
        await b.go_to(5500)
        if key in HOLDS_POWER:
            b.driver.request_erg(210, b.report)
            await b.until(lambda: b.trainer.erg_watts == 210)
            await b.until(lambda: b.driver.snapshot().erg_watts == 210)
        asked = len(b.sent(key, fc.OpCode.REQUEST_CONTROL))
        b.fleet.drop(key)
        b.trainer.erg_watts = b.trainer.gradient_pct = None  # as after a power cut
        b.trainer.release()
        await b.pass_time(1)
        await b.until(lambda: b.shown(key).state == "connected" and b.control.ready)
        assert len(b.sent(key, fc.OpCode.REQUEST_CONTROL)) > asked
        if key in HOLDS_POWER:
            await b.until(lambda: b.trainer.erg_watts == 210)
        else:
            await b.until(lambda: b.trainer.gradient_pct > 0.5)

    @pytest.mark.parametrize("key", CONTROLLABLE)
    async def test_nothing_is_left_behind(self, on_trainer, key):
        b = await on_trainer(key)
        b.start()
        await b.go_to(5500)
        if key in HOLDS_POWER:
            b.driver.request_erg(210, b.report)
            await b.until(lambda: b.trainer.erg_watts == 210)
            await b.until(lambda: b.control.ready)
        await b.close()
        assert b.trainer.erg_watts is None
        assert abs(b.trainer.gradient_pct) < 0.1


class TestAwkwardTrainers:
    async def test_erg_only_has_no_gears_and_says_so(self, on_trainer):
        b = await on_trainer("erg-only")
        b.start()
        gear = b.driver.gear
        b.driver.shift(1, b.report)
        await b.until(lambda: b.refusals)
        assert b.refusals == [NO_GEARS]
        assert b.driver.gear == gear

    async def test_a_bike_with_nothing_to_set_is_never_asked_for_control(self, on_trainer):
        """There is one that stops sending data when it is."""
        b = await on_trainer("bike")
        b.start()
        await b.pass_time(20)
        assert b.fleet.devices["bike"].requests == []
        assert b.power_w > 0
        assert b.driver.snapshot().control == "unsupported"

    async def test_another_app_has_control(self, on_trainer):
        b = await on_trainer("taken")
        b.start()
        await b.until(lambda: b.driver.snapshot().control == "blocked")
        assert "another app" in b.driver.snapshot().problem
        await b.pass_time(5)
        assert b.power_w > 0

    async def test_one_that_never_answers_is_believed(self, on_trainer):
        b = await on_trainer("silent")
        state = b.driver.snapshot()
        assert state.control == "granted"
        assert "doesn't confirm" in state.problem

    async def test_limits_it_does_not_tell_are_found(self, on_trainer, monkeypatch):
        b = await on_trainer("narrow")
        b.start()
        b.state.change_route(None)
        for asked, felt in ((14.0, 6.0), (11.0, 6.0), (-8.0, 0.0), (3.0, 3.0)):
            b.state.set_gradient(asked)
            b.rider.resting = True  # hands off the shifter
            b.driver._gear = b.driver._gears.neutral_gear
            await b.until(lambda felt=felt: b.trainer.gradient_pct == felt)
        too_steep = [r for r in b.sent("narrow", 0x11) if r[3:5] == b"\x4c\x04"]  # 11 %
        assert too_steep == []  # the limit is known by then

    async def test_targets_land_on_its_steps(self, on_trainer):
        b = await on_trainer("narrow")
        b.start()
        for asked, held in ((233, 230), (900, 400), (20, 50)):
            b.driver.request_erg(asked, b.report)
            await b.until(lambda held=held: b.trainer.erg_watts == held)
        assert b.refusals == []

    async def test_its_own_buttons_are_overruled_with_a_word(self, on_trainer):
        b = await on_trainer("buttons")
        b.start()
        b.driver.request_erg(200, b.report)
        await b.until(lambda: b.trainer.erg_watts == 200)
        await b.until(lambda: b.overruled > 0)
        await b.until(lambda: b.trainer.erg_watts == 200)

    async def test_writes_are_spaced_out_for_one_that_hangs_up(self, on_trainer):
        b = await on_trainer("hangs-up")
        await b.until(lambda: b.control._pace_s > 0 and b.control.ready)
        connected = b.fleet.devices["hangs-up"].client
        b.start()
        for pct in (1.0, 2.0, 3.0):
            b.state.change_route(None)
            b.state.set_gradient(pct)
            await b.pass_time(5)
        assert b.fleet.devices["hangs-up"].client is connected

    async def test_smart_trainer_with_its_makers_protocol(self, bench):
        b = bench("makers-protocol")
        await b.find()
        assert b.shown("makers-protocol").roles == ["power_meter"]
        await b.use("makers-protocol", "power_meter")
        assert "protocol of its maker" in b.shown("makers-protocol").note
        b.start()
        await b.pass_time(20)
        assert b.telemetry["speed_mps"] > 3


class TestSources:
    async def test_a_power_meter_replaces_the_trainers_figure(self, bench):
        b = bench("full", "pedals")
        await b.find()
        await b.use("full", "trainer")
        await b.use("pedals", "power_meter")
        b.start()
        b.driver.request_erg(200, b.report)
        await b.until(lambda: b.trainer.erg_watts == 200)
        await b.pass_time(15)
        b.powers.clear()
        await b.pass_time(20)
        assert 200 < sum(b.powers) / len(b.powers) < 220  # 5 % more, and nothing twice
        assert min(b.powers) > 190  # never back and forth

        b.fleet.devices["pedals"].gone = True
        await b.pass_time(10)
        assert b.power_w == pytest.approx(200, abs=20)  # the trainer's
        assert b.shown("pedals").state == "reconnecting"

    async def test_one_device_through_two_services(self, on_trainer):
        b = await on_trainer("full")
        await b.use("full", "power_meter")
        await b.until(lambda: b.control.ready)
        b.start()
        b.driver.request_erg(200, b.report)
        await b.until(lambda: b.trainer.erg_watts == 200)
        await b.pass_time(15)
        assert b.power_w == pytest.approx(200, abs=20)
        assert b.telemetry["cadence_rpm"] > 60

    async def test_pedals_bring_the_cadence_along(self, bench):
        b = bench("no-cadence", "pedals")
        await b.find()
        await b.use("no-cadence", "trainer")
        b.start()
        await b.pass_time(15)
        assert b.telemetry["cadence_rpm"] == 0
        assert b.shown("no-cadence").measures == ["power"]
        await b.use("pedals", "power_meter")
        await b.pass_time(15)
        assert b.telemetry["cadence_rpm"] > 60
        assert b.shown("pedals").measures == ["cadence", "power"]

    async def test_a_slow_meter_does_not_flicker(self, bench):
        b = bench("full", "slow-meter")
        await b.find()
        await b.use("full", "trainer")
        await b.use("slow-meter", "power_meter")
        b.start()
        b.driver.request_erg(300, b.report)
        await b.until(lambda: b.trainer.erg_watts == 300)
        await b.pass_time(20)
        b.powers.clear()
        await b.pass_time(30)
        assert len(set(b.powers)) <= 11  # a new figure every three seconds, never the trainer's

    @pytest.mark.parametrize("key", ["cadence-pod", "combo-pod"])
    async def test_cadence_sensor(self, bench, key):
        b = bench("no-cadence", key)
        await b.find()
        await b.use("no-cadence", "trainer")
        await b.use(key, "cadence")
        b.start()
        await b.pass_time(30)
        assert b.telemetry["cadence_rpm"] == pytest.approx(b.rider._cadence_rpm, abs=12)
        assert b.shown(key).error is None

    async def test_speed_sensor_is_told_to_be_no_cadence_sensor(self, bench):
        b = bench("speed-pod")
        await b.find()
        await b.use("speed-pod", "cadence")
        await b.until(lambda: b.shown("speed-pod").error is not None, 20)
        shown = b.shown("speed-pod")
        assert (shown.state, shown.error.reason) == ("connected", "unsupported")
        assert "speed of a wheel" in shown.error.message

    async def test_sensor_that_falls_asleep_comes_back(self, bench):
        b = bench("no-cadence", "sleepy-pod")
        await b.find()
        await b.use("no-cadence", "trainer")
        await b.use("sleepy-pod", "cadence")
        b.start()
        await b.until(lambda: b.shown("sleepy-pod").state == "reconnecting", 60)
        await b.pass_time(5)
        assert b.telemetry["cadence_rpm"] == 0
        await b.until(lambda: b.shown("sleepy-pod").state == "connected", 60)
        await b.pass_time(5)
        assert b.telemetry["cadence_rpm"] > 40

    async def test_silent_device_is_noticed(self, bench, monkeypatch):
        monkeypatch.setattr(devices_module, "QUIET_S", 0.05)
        b = bench("full")
        await b.find()
        await b.use("full", "trainer")
        assert not b.shown("full").quiet
        b.fleet.devices["full"].frozen = True
        await asyncio.sleep(0.15)
        assert b.shown("full").quiet
        b.fleet.devices["full"].frozen = False
        await b.pass_time(1)
        assert not b.shown("full").quiet


class TestRememberedDevices:
    async def test_watch_with_a_new_address_is_the_same_watch(self, bench):
        b = bench("watch", "strap")
        await b.find()
        await b.use("watch", "heart_rate")
        old = b.id("watch")
        await b.until(lambda: b.telemetry["hr_bpm"])
        b.fleet.drop("watch")
        assert b.id("watch") != old
        await b.pass_time(5)
        await b.find()
        await b.until(lambda: b.shown("watch").state == "connected")
        assert [d.id for d in b.manager.snapshot().devices if d.active_roles] == [b.id("watch")]
        assert [p.address for p in b.manager._store.load()] == [b.id("watch")]

    async def test_a_trainer_is_never_followed_by_name(self, bench):
        b = bench("full", "twin")
        await b.find()
        await b.use("full", "trainer")
        b.fleet.devices["full"].gone = True
        b.fleet.drop("full")
        await b.pass_time(5)
        await b.find()
        await b.pass_time(5)
        assert b.shown("twin").state == "available"
        assert b.fleet.devices["twin"].client is None

    async def test_not_there_today(self, bench):
        b = bench("full", "erg-only")
        await b.find()
        await b.use("full", "trainer")
        await b.close()

        again = bench("full", "erg-only")
        again.fleet.devices["full"].gone = True
        with contextlib.suppress(AssertionError):
            await again.until(lambda: again.shown("full").state == "failed", 20)
        shown = again.shown("full")
        assert (shown.state, shown.error.reason) == ("failed", "not_found")
        # Another one can take its place, and it is forgotten then.
        await again.find()
        await again.use("erg-only", "trainer")
        assert again.shown("full").active_roles == []
        assert [p.address for p in again.manager._store.load()] == [again.id("erg-only")]

    @pytest.mark.parametrize(
        ("platform", "address"),
        [
            ("darwin", "AA:BB:CC:DD:EE:FF"),
            ("linux", "11111111-2222-3333-4444-555555555555"),
            ("win32", "11111111-2222-3333-4444-555555555555"),
        ],
    )
    async def test_chosen_on_another_system(self, monkeypatch, platform, address):
        monkeypatch.setattr(ble.sys, "platform", platform)
        monkeypatch.setattr(ble, "BleakClient", None)  # not even tried
        statuses = []
        task = asyncio.create_task(
            ble.stream_device(address, ["hr"], lambda _r: None, on_status=statuses.append)
        )
        await asyncio.sleep(0.01)
        assert not task.done()
        task.cancel()
        assert statuses[-1].state == "failed"
        assert "another computer" in str(statuses[-1].error)
