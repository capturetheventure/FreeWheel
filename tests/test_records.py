"""Tests for timing climbs and laps. No clock and no disk: the rides are lists of ticks."""

from __future__ import annotations

from dataclasses import replace

import pytest

from bridge.records import Bests, Effort, EffortTimer, RiddenRoad, bests_on
from routes import Route, RoutePoint
from tests.test_climbs import heights

ANNA = "1f0c44ab"
NOBODY_YET = Bests(climbs=(None,))


def road(*parts: tuple[float, float], loop: bool) -> Route:
    points = tuple(RoutePoint(10.0 * i, 0.0, 10.0 * i, h) for i, h in enumerate(heights(*parts)))
    return Route("r", "R", loop, points, (0.0, 0.0))


# 3 km, with the climb in the middle.
LINE = road((1000, 0), (1000, 6), (1000, 0), loop=False)
LOOP = road((1000, 0), (1000, 6), (1000, -6), loop=True)
CLIMB = LOOP.climbs[0]


class Ride:
    """Rides at a steady speed, a tick every 50 ms."""

    def __init__(self, route: Route, bests: Bests | None = NOBODY_YET, hz: float = 20) -> None:
        self.timer = EffortTimer(route, bests)
        self.t = self.d = 0.0
        self.wall = 1_800_000_000.0
        self.dt = 1 / hz

    def to(self, distance_m: float, mps: float = 10.0) -> Ride:
        while self.d < distance_m:
            self.t += self.dt
            self.wall += self.dt
            self.d += mps * self.dt
            self.timer.tick(self.t, self.d, self.wall)
        return self

    def pause(self, seconds: float) -> Ride:
        for _ in range(round(seconds * 20)):
            self.wall += 0.05
            self.timer.pause()
        return self

    def sleep(self, seconds: float) -> Ride:
        """The computer did: nothing was called, and no riding time has passed."""
        self.wall += seconds
        return self

    def done(self, kind: str) -> list[Effort]:
        return [effort for effort in self.timer.finished if effort.kind == kind]


class TestTiming:
    @pytest.mark.parametrize("hz", [20, 3, 1])
    def test_the_time_is_taken_at_the_line(self, hz):
        (climb,) = Ride(LINE, hz=hz).to(2500, mps=7.3).done("climb")
        assert climb.time_s == pytest.approx(climb.length_m / 7.3, abs=1e-6)
        assert climb.started_at_s == pytest.approx(climb.start_m / 7.3, abs=1e-6)
        assert climb.counts and climb.is_record and climb.best_s is None

    def test_every_lap_is_a_new_go(self):
        ride = Ride(LOOP).to(3000, 10).to(6000, 12).to(9100, 11)
        assert [e.time_s for e in ride.done("lap")] == pytest.approx([300, 250, 272.7], abs=0.1)
        assert [e.lap for e in ride.done("climb")] == [1, 2, 3]
        assert [e.is_record for e in ride.done("lap")] == [True, True, False]
        assert [e.best_s for e in ride.done("lap")] == pytest.approx([None, 300, 250], abs=0.1)

    def test_a_road_with_an_end_is_ridden_once(self):
        ride = Ride(LINE).to(9500)  # the distance goes on at the end of the road
        assert [e.name for e in ride.done("lap")] == ["The whole route"]
        assert len(ride.done("climb")) == 1
        assert ride.timer.under_way == []

    def test_a_climb_across_the_start_line(self):
        route = road((500, 6), (500, 0), (1000, -6), (500, 0), (500, 6), loop=True)
        ride = Ride(route).to(2900)
        # The ride began halfway up, which is no go at it.
        assert ride.done("climb") == []
        ride.to(4000)
        (climb,) = ride.done("climb")
        assert climb.time_s == pytest.approx(climb.length_m / 10)
        assert climb.lap == 1  # where it began
        assert len(ride.done("lap")) == 1

    def test_half_a_climb_is_none(self):
        ride = Ride(LINE).to(1500)
        assert ride.timer.finished == []
        assert [each.kind for each in ride.timer.under_way] == ["lap", "climb"]

    @pytest.mark.parametrize("to_m", [1500.0, 1005.0])
    def test_a_jump_drops_what_is_open(self, to_m):
        ride = Ride(LINE).to(1100)
        ride.d = to_m  # further up, or back to where the climb has begun already
        ride.to(3500)
        assert ride.timer.finished == []

    def test_after_a_jump_back_to_the_foot_it_starts_anew(self):
        ride = Ride(LINE).to(1500)
        ride.d = 900
        ride.to(3500)
        (climb,) = ride.done("climb")
        assert climb.time_s == pytest.approx(climb.length_m / 10)
        assert ride.done("lap") == []

    def test_a_ride_that_starts_over_drops_what_is_open(self):
        ride = Ride(LINE).to(1500)
        ride.t = ride.d = 0.0
        ride.to(1200)
        (climb,) = (each for each in ride.timer.under_way if each.kind == "climb")
        assert climb.started_at_s == pytest.approx(climb.start_m / 10)

    def test_splits_say_when_each_part_was_done(self):
        (climb,) = Ride(LINE).to(CLIMB.start_m + 500, 5).to(2500, 10).done("climb")
        assert len(climb.splits_s) == 10
        assert climb.splits_s[-1] == climb.time_s
        assert climb.after(0) == 0
        assert climb.after(0.25) == pytest.approx(0.25 * climb.length_m / 5, abs=0.5)
        assert climb.after(1) == climb.time_s

    def test_a_long_lap_has_no_more_than_a_hundred(self):
        long = road((50_000, 0), loop=False)
        (lap,) = Ride(long, Bests(()), hz=2).to(50_100, 20).done("lap")
        assert len(lap.splits_s) == 100


class TestPauses:
    def test_a_climb_with_a_pause_has_a_time_but_is_no_record(self):
        (climb,) = Ride(LINE).to(1500).pause(30).to(2500).done("climb")
        assert climb.time_s == pytest.approx(climb.length_m / 10)
        assert climb.stopped_s == pytest.approx(30, abs=0.1)
        assert climb.paused and not climb.counts and not climb.is_record

    def test_however_short(self):
        (climb,) = Ride(LINE).to(1500).pause(0.5).to(2500).done("climb")
        assert not climb.counts

    def test_a_pause_before_the_foot_doesnt_matter(self):
        (climb,) = Ride(LINE).to(500).pause(30).to(2500).done("climb")
        assert climb.counts and not climb.paused

    def test_a_computer_that_slept_is_a_pause(self):
        (climb,) = Ride(LINE).to(1500).sleep(60).to(2500).done("climb")
        assert not climb.counts

    def test_a_late_tick_is_none(self):
        (climb,) = Ride(LINE).to(1500).sleep(1.2).to(2500).done("climb")
        assert climb.counts

    def test_a_stop_for_water_is_part_of_a_lap(self):
        (lap,) = Ride(LINE).to(500).pause(10).to(2500).pause(15).to(3100).done("lap")
        assert lap.time_s == pytest.approx(300)
        assert lap.paused and lap.counts and lap.is_record

    def test_a_lap_in_pieces_is_none(self):
        (lap,) = Ride(LINE).to(500).pause(10).to(2500).pause(25).to(3100).done("lap")
        assert not lap.counts and not lap.is_record


class TestBests:
    def best(self, route: Route = LINE, mps: float = 10) -> Bests:
        ride = Ride(route).to(3100, mps)
        return bests_on(
            route, ANNA, [RiddenRoad("a", ANNA, route.fingerprint, tuple(ride.timer.finished))]
        )

    def test_ahead_and_behind_on_the_way(self):
        ride = Ride(LINE, self.best()).to(CLIMB.start_m + 50, 8)
        climb = ride.timer.under_way[1]
        assert climb.behind_s is None  # too early to say
        ride.to(CLIMB.start_m + 400, 8)
        assert climb.behind_s == pytest.approx(400 / 8 - 400 / 10, abs=1)
        ride.to(CLIMB.start_m + 900, 20)
        assert climb.behind_s == pytest.approx(10 - 25, abs=1)

    def test_a_steady_difference_doesnt_flicker(self):
        ride = Ride(LINE, self.best()).to(1200, 9)
        seen = set()
        for i in range(60):
            ride.to(1200 + 10 * i, 9.9 if i % 2 else 10.1)
            seen.add(ride.timer.under_way[1].behind_s)
        assert len(seen) == 1

    def test_slower_is_no_record(self):
        (climb,) = Ride(LINE, self.best()).to(2500, 9).done("climb")
        assert not climb.is_record
        assert climb.best_s == pytest.approx(climb.length_m / 10)

    def test_without_a_rider_there_are_only_times(self):
        ride = Ride(LOOP, None).to(6100)
        assert len(ride.done("lap")) == 2
        assert not any(e.is_record or e.best_s for e in ride.timer.finished)
        assert all(each.behind_s is None for each in ride.timer.under_way)

    def test_belong_to_the_rider_and_the_road(self):
        efforts = tuple(Ride(LINE).to(3100).timer.finished)
        print_ = LINE.fingerprint
        rides = [
            RiddenRoad("a", "somebody", print_, efforts),
            RiddenRoad("b", ANNA, LOOP.fingerprint, efforts),
            RiddenRoad("c", ANNA, print_, tuple(replace(e, paused=True) for e in efforts[:1])),
        ]
        assert bests_on(LINE, ANNA, rides) == Bests((None,))
        assert bests_on(LINE, ANNA, [*rides, RiddenRoad("d", ANNA, print_, efforts)]).lap

    def test_a_climb_is_known_by_where_it_is(self):
        efforts = Ride(LINE).to(3100).timer.finished
        (climb,) = (e for e in efforts if e.kind == "climb")

        def known(**changes) -> bool:
            ride = RiddenRoad("a", ANNA, LINE.fingerprint, (replace(climb, **changes),))
            return bests_on(LINE, ANNA, [ride]).climbs[0] is not None

        assert known(name="Climb 7")
        assert known(start_m=climb.start_m + 45)
        assert not known(start_m=climb.start_m + 60)
        assert not known(length_m=climb.length_m + 80)
