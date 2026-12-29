"""Tests for `bridge.autopause`, with a clock turned by hand."""

from __future__ import annotations

import pytest

from bridge.autopause import GO_S, GRACE_S, STOP_S, AutoPause
from bridge.session import RideSession
from bridge.state import FusedState
from routes import build_route
from routes.gpx import TrackPoint

TICK_S = 0.05


def road(*slopes: tuple[float, float]):
    """A straight one, from (metres, percent) pairs."""
    lat, elevation = 0.0, 1000.0
    points = [TrackPoint(lat, 0.0, elevation)]
    for metres, pct in slopes:
        for _ in range(int(metres // 10)):
            lat += 10 / 111_195
            elevation += pct / 10
            points.append(TrackPoint(lat, 0.0, elevation))
    return build_route(points, id="test", name="Test")


class Ride:
    """The bridge's loop, with a trainer that reports `period_s` apart."""

    def __init__(self, tmp_path, route=None, *, period_s: float = 1.0) -> None:
        self.state = FusedState(route=route)
        self.session = RideSession(self.state, tmp_path)
        self.has_target = False
        self.auto = AutoPause(self.state, self.session, lambda: self.has_target)
        self.now = 0.0
        self.period_s = period_s
        self._due = 0.0
        self.changes: list[tuple[float, str]] = []

    def run(self, seconds: float, watts: float | None, rpm: float | None = None) -> None:
        """`watts` None: nothing is reported."""
        end = self.now + seconds
        while self.now < end - 1e-9:
            self.now += TICK_S
            if watts is not None and self.now >= self._due - 1e-9:
                self._due = self.now + self.period_s
                self.report(watts, rpm if rpm is not None else (85.0 if watts else 0.0))
            self.state.advance(self.now)
            self.session.tick(now=self.now)
            if self.auto.tick(now=self.now):
                self.changes.append((self.now, self.session.state))

    def report(self, watts: float, rpm: float) -> None:
        reading = {
            "service": "trainer",
            "instantaneous_speed_kmh": 30.0,  # the flywheel turns on, whoever is on it
            "instantaneous_cadence_rpm": rpm,
            "instantaneous_power_w": watts,
        }
        self.state.ingest(reading, now=self.now)

    def start(self) -> None:
        self.session.start(75.0, 8.0, now=self.now)
        self.run(GRACE_S + 5, 200)
        assert self.session.state == "riding"


@pytest.mark.parametrize("period_s", [0.25, 0.5, 1.0])
def test_pauses_soon_after_the_legs_stop_and_goes_on_when_they_turn(tmp_path, period_s):
    ride = Ride(tmp_path, period_s=period_s)
    ride.start()
    stopped = ride.now
    ride.run(STOP_S + 5, 0)
    ((paused, state),) = ride.changes
    assert state == "paused"
    assert ride.session.auto_paused
    assert STOP_S <= paused - stopped <= STOP_S + period_s + 0.1

    elapsed, distance = ride.session.elapsed_s, ride.state.distance_m
    ride.run(60, 0)
    assert (ride.session.elapsed_s, ride.state.distance_m) == (elapsed, distance)

    back = ride.now
    ride.run(5, 120)
    (_, (resumed, state)) = ride.changes
    assert state == "riding"
    assert not ride.session.auto_paused
    assert GO_S <= resumed - back <= GO_S + period_s + 0.1


def test_dropped_readings_change_nothing(tmp_path):
    ride = Ride(tmp_path)
    ride.start()
    for _ in range(5):
        ride.run(1, 0)
        ride.run(3, 200)
        ride.run(STOP_S - 1.5, 0)
        ride.run(3, 200)
    # A zero and then silence is a connection lost, not a rider who has stopped.
    ride.run(0.5, 0)
    ride.run(20, None)
    assert ride.changes == []


def test_a_nudge_of_the_pedals_is_not_a_start(tmp_path):
    ride = Ride(tmp_path, period_s=0.5)
    ride.start()
    ride.run(STOP_S + 3, 0)
    ride.run(0.5, 30, 25)
    ride.run(5, 0)
    ride.run(5, 5, 12)  # turning them slowly backwards into place
    assert [state for _, state in ride.changes] == ["paused"]


def test_a_little_power_from_nobody_still_counts_as_stopped(tmp_path):
    ride = Ride(tmp_path)
    ride.start()
    ride.run(STOP_S + 3, 4, 0)
    assert ride.session.auto_paused


def test_trainer_without_cadence_is_judged_by_power(tmp_path):
    ride = Ride(tmp_path)
    ride.start()
    ride.run(20, 180, 0)
    assert ride.changes == []


def test_spinning_without_power_is_pedalling(tmp_path):
    ride = Ride(tmp_path)
    ride.start()
    ride.run(20, 0, 60)
    assert ride.changes == []


class TestCoasting:
    def test_over_the_top_and_down_at_speed(self, tmp_path):
        ride = Ride(tmp_path, road((400, 0), (1500, -6), (3000, 0)))
        ride.start()
        # Rolls towards the edge, some seconds before it.
        while ride.state.lowest_gradient_pct(ride.state.speed_mps * 4) > -1:
            ride.run(TICK_S, 200)
        assert ride.state.gradient_pct > -1
        while ride.state.distance_m < 1850:
            ride.run(1, 0)
        assert ride.changes == []
        # The descent is behind them. Fast at first, they roll on; then it is a stop.
        ride.run(60, 0)
        ((_, state),) = ride.changes
        assert state == "paused"
        assert ride.state.speed_mps < 30 / 3.6

    def test_a_climb_doesnt_carry_anyone(self, tmp_path):
        ride = Ride(tmp_path, road((3000, 5)))
        ride.start()
        ride.run(STOP_S + 2, 0)
        assert ride.session.auto_paused

    def test_nothing_carries_a_rider_with_a_workouts_target(self, tmp_path):
        ride = Ride(tmp_path, road((3000, -4)))
        ride.start()
        ride.has_target = True
        ride.run(STOP_S + 2, 0)
        assert ride.session.auto_paused

    def test_the_run_out_of_a_descent_is_part_of_it(self, tmp_path):
        """Three Walls on 2026-12-29: rolling at 37 km/h, no longer pedalling."""
        ride = Ride(tmp_path, road((300, 0), (600, -5), (400, 0), (1500, 3)))
        ride.start()
        while ride.state.distance_m < 1000:
            ride.run(1, 0 if ride.state.distance_m > 320 else 200)
        assert ride.state.speed_mps > 30 / 3.6
        assert ride.changes == []

    def test_free_ride_goes_by_the_gradient_set(self, tmp_path):
        ride = Ride(tmp_path)
        ride.start()
        ride.state.set_gradient(-3)
        ride.run(30, 0)
        assert ride.changes == []


class TestWhoPaused:
    def test_the_riders_own_pause_stays(self, tmp_path):
        ride = Ride(tmp_path)
        ride.start()
        ride.session.pause(now=ride.now)
        ride.run(30, 200)
        assert ride.session.state == "paused"
        assert ride.changes == []

    def test_pausing_an_automatic_pause_makes_it_the_riders(self, tmp_path):
        ride = Ride(tmp_path)
        ride.start()
        ride.run(STOP_S + 2, 0)
        assert ride.session.auto_paused
        ride.session.pause(now=ride.now)
        assert not ride.session.auto_paused
        ride.run(30, 200)
        assert ride.session.state == "paused"

    def test_resuming_by_hand_gives_time_to_get_going(self, tmp_path):
        ride = Ride(tmp_path)
        ride.start()
        ride.run(30, 0)
        ride.session.resume()
        ride.run(GRACE_S - 1, 0)
        assert ride.session.state == "riding"
        ride.run(2, 0)
        assert ride.session.auto_paused

    def test_so_does_starting(self, tmp_path):
        ride = Ride(tmp_path)
        ride.run(30, 0)
        ride.session.start(75.0, 8.0, now=ride.now)
        ride.run(GRACE_S - 1, 0)
        assert ride.session.state == "riding"
        ride.run(2, 0)
        assert ride.session.auto_paused
        ride.run(3, 100)
        assert ride.session.state == "riding"


class TestTurnedOff:
    def test_never_pauses(self, tmp_path):
        ride = Ride(tmp_path)
        ride.auto.enabled = False
        ride.start()
        ride.run(30, 0)
        assert ride.changes == []

    def test_during_an_automatic_pause_leaves_it_to_the_rider(self, tmp_path):
        ride = Ride(tmp_path)
        ride.start()
        ride.run(STOP_S + 2, 0)
        ride.auto.enabled = False
        ride.run(10, 200)
        assert ride.session.state == "paused"
        assert not ride.session.auto_paused


def test_without_a_ride_nothing_happens(tmp_path):
    ride = Ride(tmp_path)
    ride.run(30, 0)
    ride.run(30, 200)
    assert ride.session.state == "not_started"
    assert ride.changes == []
