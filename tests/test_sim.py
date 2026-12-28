"""Tests for `sensors.sim_rider` — the ride generator (no waiting: time is a
parameter) — and for `sensors.sim`, which plays it in real time and as devices."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from functools import cache
from itertools import pairwise
from statistics import mean
from typing import NamedTuple

import pytest

from bridge.sim_road import SimulatedRoad
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from physics.gears import Drivetrain, geared_gradient
from routes import STANDARD_ROUTE_PATHS, load_route
from sensors import sim
from sensors.control import Simulation, TargetPower, TrainerControl
from sensors.profiles import ftms, hr
from sensors.sim import TRAINER_ADDRESS, SimulatedRadio, stream
from sensors.sim_rider import TICK_S, SimulatedRider, SoloRoad

SEEDS = range(5)
RIDE_S = 1200


def _split(readings: list[dict]) -> tuple[list[dict], list[dict]]:
    trainer = [r for r in readings if r["service"] == "trainer"]
    strap = [r for r in readings if r["service"] == "hr"]
    assert len(trainer) + len(strap) == len(readings)
    return trainer, strap


class TestDeterminism:
    def test_same_seed_same_ride(self):
        assert SimulatedRider(7).advance(RIDE_S) == SimulatedRider(7).advance(RIDE_S)

    def test_different_seed_different_ride(self):
        assert SimulatedRider(7).advance(60) != SimulatedRider(8).advance(60)

    def test_step_size_does_not_change_the_ride(self):
        whole = SimulatedRider(7).advance(300)
        rider = SimulatedRider(7)
        sliced = [r for _ in range(3000) for r in rider.advance(0.1)]
        # 3000 * 0.1 can land a hair short of 300 and miss the final tick.
        assert len(whole) - len(sliced) <= 2
        assert sliced == whole[: len(sliced)]

    def test_unseeded_ride_can_be_replayed_from_its_seed(self):
        rider = SimulatedRider()
        assert SimulatedRider(rider.seed).advance(60) == rider.advance(60)


class TestReadings:
    def test_same_keys_as_real_sensors(self):
        trainer, strap = _split(SimulatedRider(1).advance(1))
        real_trainer = ftms.parse(bytes.fromhex("0000 0000"))
        real_strap = hr.parse(bytes([0x00, 72]))
        assert trainer[0].keys() == {"address", "service", *vars(real_trainer)}
        assert strap[0].keys() == {"address", "service", *vars(real_strap)}
        json.dumps([trainer[0], strap[0]])  # `sensors simulate` prints them

    def test_notification_rates(self):
        trainer, strap = _split(SimulatedRider(1).advance(60))
        assert len(trainer) == 60 / TICK_S
        assert len(strap) == 60

    def test_fused_state_accepts_them(self):
        state = FusedState()
        readings = SimulatedRider(1, warmup_s=0).advance(3)
        for reading in readings:
            state.ingest(reading, now=100.0)
        last, strap = _split(readings)[0][-1], _split(readings)[1][-1]
        snap = state.snapshot(now_ms=0, now_s=100.0)
        assert snap["power_w"] == last["instantaneous_power_w"] > 0
        assert snap["cadence_rpm"] == last["instantaneous_cadence_rpm"] > 0
        assert snap["hr_bpm"] == strap["bpm"]
        # The trainer's own speed figure is ignored: speed is simulated from
        # power, so a rider who has only just started is still at rest.
        assert last["instantaneous_speed_kmh"] > 0
        assert snap["speed_mps"] == 0.0


class Moment(NamedTuple):
    distance_m: float
    gradient_pct: float
    speed_kmh: float
    power_w: int
    cadence_rpm: float
    bpm: int
    gear: int


class Ride:
    """A rider alone on a road, and everything that happened."""

    def __init__(
        self, seed: int = 1, gradient_at: Callable[[float], float] = lambda _m: 0.0, **kwargs
    ) -> None:
        self.rider = SimulatedRider(seed, **kwargs)
        self.road = self.rider.road = SoloRoad(self.rider.trainer, gradient_at)
        self.moments: list[Moment] = []
        self._bpm = 0

    def tick(self) -> None:
        readings = self.rider.advance(TICK_S)
        self._bpm = next((r["bpm"] for r in readings if r["service"] == "hr"), self._bpm)
        view, trainer = self.road.look(), readings[0]
        self.moments.append(
            Moment(
                self.road.distance_m,
                view.gradient_pct,
                view.speed_mps * 3.6,
                trainer["instantaneous_power_w"],
                trainer["instantaneous_cadence_rpm"],
                self._bpm,
                view.gear,
            )
        )

    def go(self, seconds: float) -> list[Moment]:
        """The moments of the next `seconds`."""
        before = len(self.moments)
        for _ in range(round(seconds / TICK_S)):
            self.tick()
        return self.moments[before:]

    def until(self, distance_m: float) -> list[Moment]:
        before = len(self.moments)
        while self.road.distance_m < distance_m:
            self.tick()
            assert len(self.moments) < 40_000, "stuck"
        return self.moments[before:]


def _on(gradient_pct: float, **kwargs) -> Ride:
    return Ride(gradient_at=lambda _m: gradient_pct, warmup_s=0, **kwargs)


# The same seed on the same road is the same ride (`TestDeterminism`), so those
# that several tests look at are ridden once.


@cache
def _flat_ride(seed: int) -> tuple[Moment, ...]:
    return tuple(Ride(seed).go(RIDE_S))


@cache
def _climb(seed: int) -> tuple[Moment, ...]:
    return tuple(_on(7, seed=seed).go(2400))


@pytest.mark.parametrize("seed", SEEDS)
class TestFlatRide:
    def test_values_stay_plausible(self, seed):
        moments = _flat_ride(seed)[240:]  # after setting off
        assert all(0 <= m.power_w <= 400 for m in moments)
        assert all(0 <= m.cadence_rpm <= 115 for m in moments)
        assert all(20 <= m.speed_kmh <= 45 for m in moments)
        assert all(80 <= m.bpm <= 185 for m in moments)

        assert 170 <= mean(m.power_w for m in moments) <= 230
        assert max(m.power_w for m in moments) > 260  # surges happen
        assert 78 <= mean(m.cadence_rpm for m in moments if m.cadence_rpm) <= 92

    def test_warmup_ramps_up(self, seed):
        moments = Ride(seed, warmup_s=60).go(60)
        assert mean(m.power_w for m in moments[:40]) < 130
        assert mean(m.power_w for m in moments[-20:]) > 160
        assert moments[-1].bpm > moments[0].bpm

    def test_skipping_warmup_starts_at_steady_effort(self, seed):
        moments = Ride(seed, warmup_s=0).go(12)
        assert all(150 <= m.power_w <= 250 for m in moments[32:])
        assert moments[0].bpm > 120

    def test_coasts_now_and_then(self, seed):
        moments = _flat_ride(seed)[8:]  # after setting off
        coasting = [m for m in moments if m.cadence_rpm == 0]
        assert coasting
        assert all(m.power_w == 0 for m in coasting)

    def test_heart_rate_never_jumps(self, seed):
        bpm = [m.bpm for m in _flat_ride(seed)]
        assert max(abs(b - a) for a, b in pairwise(bpm)) <= 3
        assert max(bpm) - min(bpm) > 30  # smooth, but not flat


@pytest.mark.parametrize("seed", SEEDS)
class TestRoad:
    def test_works_harder_uphill_and_never_coasts(self, seed):
        flat, climb = _on(0, seed=seed).go(600), _climb(seed)[: 600 * 4]
        assert mean(m.power_w for m in climb) > 1.15 * mean(m.power_w for m in flat)
        riding = climb[40:]
        assert min(m.power_w for m in riding) > 150
        assert all(60 <= m.cadence_rpm <= 105 for m in riding)
        assert climb[-1].bpm > 145

    def test_long_climb_is_paced(self, seed):
        moments = _climb(seed)
        first, last = moments[: 300 * 4], moments[-600 * 4 :]
        assert 215 < mean(m.power_w for m in last) < mean(m.power_w for m in first) < 280

    def test_steep_ramp_slows_the_legs_and_takes_easy_gears(self, seed):
        ride = Ride(seed, lambda m: 0.0 if m < 1500 else min(15.0, (m - 1500) / 5), warmup_s=0)
        flat = ride.until(1500)[-40:]
        ramp = ride.until(1800)
        steep = [m for m in ramp if m.gradient_pct == 15.0]
        assert steep[-1].gear <= 5 < 12 < flat[-1].gear
        assert max(m.power_w for m in steep) > 270
        assert min(m.cadence_rpm for m in ramp) < 68 < mean(m.cadence_rpm for m in steep)
        # Never bogged down, unless the legs were just starting after a coast.
        assert all(m.cadence_rpm > 45 for m in ramp if m.gradient_pct > 6)

    def test_fast_descent_is_coasted(self, seed):
        moments = _on(-7, seed=seed).go(120)
        assert all(m.power_w == m.cadence_rpm == 0 for m in moments[-60 * 4 :])
        assert moments[-1].speed_kmh < 65

    def test_gentle_descent_is_pedalled_softly(self, seed):
        moments = _on(-3, seed=seed).go(600)
        assert 60 < mean(m.power_w for m in moments) < 150
        assert max(m.speed_kmh for m in moments) < 55

    def test_picks_the_effort_up_again(self, seed):
        ride = Ride(seed, lambda m: -7.0 if m < 2000 else 0.0, warmup_s=0)
        assert ride.until(2000)[-1].power_w == 0
        after = ride.go(40)
        assert max(m.power_w for m in after) > 170
        assert after[-1].gear < after[0].gear


@pytest.mark.parametrize("path", STANDARD_ROUTE_PATHS, ids=lambda path: path.stem)
def test_a_lap_looks_like_riding(path):
    """What a cyclist would call wrong, on the roads the app comes with."""
    route = load_route(path)
    ride = Ride(3, lambda m: route.at(m).gradient_pct)
    lap = ride.until(min(route.total_distance_m, 20_000))
    pedalling = [m for m in lap if m.cadence_rpm > 0]

    assert 170 < mean(m.power_w for m in lap) < 225
    assert 75 < mean(m.cadence_rpm for m in pedalling) < 92
    assert not [m for m in lap if m.gradient_pct > 1.5 and m.cadence_rpm == 0]
    # Spinning like mad at walking pace. The first seconds are for setting off.
    assert not [m for m in lap[60:] if m.speed_kmh < 9 and m.cadence_rpm > 98]
    assert not [m for m in lap if -3 < m.gradient_pct and m.speed_kmh > 70]


class TestGears:
    def test_harder_gear_slows_the_legs_and_easier_one_speeds_them_up(self):
        def after_shift(steps: int) -> float:
            ride = _on(4)
            ride.go(20)
            ride.road.shift(steps)
            return ride.go(10)[-1].cadence_rpm

        assert after_shift(4) < after_shift(0) - 10
        assert after_shift(-4) > after_shift(0) + 10

    def test_spins_out_in_a_gear_far_too_easy(self):
        ride = _on(0)
        steady = ride.go(20)[-1]
        ride.road.shift(-30)
        spinning = ride.go(12)
        assert spinning[-1].gear == 1
        assert max(m.cadence_rpm for m in spinning) < 125
        assert spinning[-1].power_w < steady.power_w / 2

    def test_leaves_a_gear_chosen_by_others_alone_for_a_while(self):
        ride = _on(0)
        own = ride.go(20)[-1].gear
        ride.road.shift(5)
        assert {m.gear for m in ride.go(29)} == {own + 5}
        assert abs(ride.go(30)[-1].gear - own) <= 2

    def test_a_new_ride_in_the_middle_gear_is_not_somebody_elses_shift(self):
        state = FusedState()
        driver = TrainerDriver(state, TrainerControl(), ride=lambda: "riding")
        rider = SimulatedRider(1, warmup_s=0)
        rider.road = SimulatedRoad(state, driver)
        rider.trainer.controlled = True

        def ride(seconds: float, start: float) -> list[float]:
            cadence = []
            for i in range(round(seconds / TICK_S)):
                now = start + i * TICK_S
                for reading in rider.advance(TICK_S):
                    state.ingest(reading, now)
                state.advance(now)
                rider.trainer.gradient_pct = geared_gradient(
                    state.gradient_pct, Drivetrain().relative(driver.gear), state.ride_params
                )
                cadence.append(state.cadence_rpm)
            return cadence

        ride(20, 0)
        own = driver.gear
        assert own > 12
        state.session_start()
        driver.ride_started()
        assert driver.gear == 12
        ride(10, 20)
        assert abs(driver.gear - own) <= 2

    def test_gets_out_of_a_gear_that_all_but_stops_the_legs(self):
        ride = _on(8)
        ride.go(20)
        ride.road.shift(30)
        assert ride.go(20)[-1].gear < 10

    def test_does_not_hunt(self):
        gears = [m.gear for m in _on(5).go(600)]
        assert sum(a != b for a, b in pairwise(gears)) < 40

    def test_does_not_shift_what_nobody_controls(self):
        ride = _on(5)
        ride.rider.trainer.controlled = False
        assert {m.gear for m in ride.go(30)} == {12}


class TestErg:
    @pytest.mark.parametrize("gradient_pct", [-8, 0, 12])
    @pytest.mark.parametrize("watts", [100, 260, 400])
    def test_holds_the_target_whatever_the_road(self, watts, gradient_pct):
        ride = _on(gradient_pct)
        ride.go(20)
        ride.rider.trainer.erg_watts = watts
        ride.go(8)
        held = ride.go(120)
        assert mean(m.power_w for m in held) == pytest.approx(watts, abs=3)
        assert all(abs(m.power_w - watts) < 30 for m in held)
        assert all(80 < m.cadence_rpm < 96 for m in held)
        assert len({m.gear for m in held}) == 1

    def test_power_takes_a_moment_and_the_legs_feel_the_step(self):
        ride = _on(0)
        before = ride.go(20)[-1]
        ride.rider.trainer.erg_watts = 400
        response = ride.go(6)
        assert response[0].power_w < 300 < 380 < response[-1].power_w
        assert min(m.cadence_rpm for m in response) < before.cadence_rpm - 3

    def test_road_is_back_afterwards(self):
        ride = _on(7)
        ride.go(20)
        ride.rider.trainer.erg_watts = 100
        ride.go(30)
        ride.rider.trainer.erg_watts = None
        assert ride.go(20)[-1].power_w > 190


class TestSameInputsSameRide:
    def test_on_a_road_with_shifts_and_erg(self):
        def ride() -> list[Moment]:
            ride = Ride(7, lambda m: 6.0 if 300 < m < 900 else -4.0)
            ride.go(40)
            ride.road.shift(-2)
            ride.go(40)
            ride.rider.trainer.erg_watts = 250
            ride.go(20)
            ride.rider.trainer.erg_watts = None
            ride.go(60)
            return ride.moments

        assert ride() == ride()

    def test_starts_from_rest_on_another_course(self):
        ride = _on(0)
        assert ride.go(20)[-1].cadence_rpm > 60
        ride.road = ride.rider.road = SoloRoad(ride.rider.trainer)
        assert ride.go(TICK_S)[0].cadence_rpm < 25


class TestTrainerControl:
    @pytest.fixture
    async def connected(self, monkeypatch):
        """The control that the bridge uses for real trainers, on the simulated one."""
        monkeypatch.setattr(sim, "CONNECT_S", 0)
        rider, control = SimulatedRider(1), TrainerControl()
        rider.trainer.controlled = False
        link = asyncio.create_task(
            SimulatedRadio(rider).stream_device(
                TRAINER_ADDRESS,
                ["trainer"],
                lambda _reading: None,
                on_status=lambda _status: None,
                control=control,
            )
        )
        async with asyncio.timeout(2):
            while True:
                if control.ready:
                    break
                await asyncio.sleep(0.001)
        yield control, rider.trainer, link
        link.cancel()
        await asyncio.gather(link, return_exceptions=True)

    async def test_gradient_and_erg_arrive(self, connected):
        control, trainer, _ = connected
        assert trainer.controlled
        assert (control.power_range.minimum_w, control.power_range.maximum_w) == (0, 800)
        assert control.info.model == "Simulated trainer"
        await control.apply(Simulation(-4.25))
        assert (trainer.gradient_pct, trainer.erg_watts) == (-4.25, None)
        await control.apply(TargetPower(230))
        assert trainer.erg_watts == 230
        await control.apply(TargetPower(1200))  # limited to the range, as for any trainer
        assert trainer.erg_watts == 800
        await control.apply(Simulation(3))
        assert (trainer.gradient_pct, trainer.erg_watts) == (3, None)

    async def test_disconnecting_lets_go(self, connected):
        control, trainer, link = connected
        await control.apply(TargetPower(230))
        link.cancel()
        await asyncio.gather(link, return_exceptions=True)
        assert (trainer.controlled, trainer.gradient_pct, trainer.erg_watts) == (False, 0, None)

    async def test_refuses_what_a_real_one_would(self):
        answers = []
        trainer = SimulatedRider(1).trainer
        trainer.controlled = False
        point = sim._SimulatedControlPoint(trainer)
        await point.start_notify(sim.fc.CONTROL_POINT_UUID, lambda _c, raw: answers.append(raw[2]))
        for request in (
            sim.fc.set_target_power(200),  # not in control yet
            sim.fc.request_control(),
            sim.fc.set_target_power(900),
            sim.fc.stop(),
        ):
            await point.write_gatt_char(sim.fc.CONTROL_POINT_UUID, request, response=True)
        assert answers == [0x05, 0x01, 0x03, 0x02]
        assert trainer.erg_watts is None


class TestStream:
    async def test_delivers_immediately_and_stops_on_event(self):
        stop = asyncio.Event()
        readings: list[dict] = []

        def on_reading(reading: dict) -> None:
            readings.append(reading)
            if len(readings) == 3:  # trainer + hr, then the second tick
                stop.set()

        async with asyncio.timeout(2):
            await stream(SimulatedRider(7), on_reading, stop_event=stop)
        assert readings == SimulatedRider(7).advance(2 * TICK_S)

    async def test_stop_interrupts_the_wait_between_ticks(self):
        stop = asyncio.Event()
        readings: list[dict] = []
        task = asyncio.create_task(stream(SimulatedRider(7), readings.append, stop_event=stop))
        await asyncio.sleep(0.01)
        stop.set()
        async with asyncio.timeout(TICK_S / 2):
            await task
        assert readings == SimulatedRider(7).advance(TICK_S)
