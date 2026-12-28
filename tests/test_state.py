"""Unit tests for `bridge.state.FusedState`.

These exercise the fusion priority logic. The server itself is a thin shell
around this; if these tests pass, the merge behavior is right regardless of
how many WebSocket clients are connected.
"""

from __future__ import annotations

import math

import pytest

from bridge.state import DECAY_S, HR_LOST_S, MAX_ADVANCE_GAP_S, STALE_S, FusedState
from physics import advance
from routes import Route, build_route
from routes.gpx import TrackPoint


def _hr(bpm: int) -> dict:
    return {"service": "hr", "bpm": bpm}


def _csc(rpm: float | None) -> dict:
    return {"service": "cadence", "rpm": rpm}


def _cps(power_w: int) -> dict:
    return {"service": "power", "instantaneous_power_w": power_w}


def _trainer(*, speed_kmh=None, cadence=None, power=None) -> dict:
    return {
        "service": "trainer",
        "instantaneous_speed_kmh": speed_kmh,
        "instantaneous_cadence_rpm": cadence,
        "instantaneous_power_w": power,
    }


class TestSingleSource:
    def test_hr_sets_bpm(self):
        s = FusedState()
        s.ingest(_hr(72))
        assert s.hr_bpm == 72

    def test_csc_sets_cadence(self):
        s = FusedState()
        s.ingest(_csc(85.0))
        assert s.cadence_rpm == pytest.approx(85.0)

    def test_csc_first_reading_none_does_not_clobber(self):
        # The crank-rpm tracker returns None on its very first sample.
        # We must keep the default 0.0 rather than crashing on float(None).
        s = FusedState()
        s.ingest(_csc(None))
        assert s.cadence_rpm == 0.0

    def test_cps_sets_power(self):
        s = FusedState()
        s.ingest(_cps(220))
        assert s.power_w == pytest.approx(220.0)

    def test_trainer_speed_is_ignored(self):
        # The flywheel's speed isn't the rider's: physics decides that.
        s = FusedState()
        s.ingest(_trainer(speed_kmh=36.0))
        assert s.speed_mps == 0.0


class TestTrainerCadenceFlowsThrough:
    """When CSC isn't fresh, the trainer's cadence — including 0 when the
    rider stops — should reach the fused state. The CSC-priority gate is
    what protects against the trainer overriding a live CSC reading."""

    def test_zero_cadence_from_trainer_when_no_csc_is_truthful(self):
        # Without a CSC sensor in play, "0" from the trainer is the honest
        # answer (whether it's a budget trainer that always reports 0 or a
        # good trainer reporting that the rider stopped pedaling).
        s = FusedState()
        s.ingest(_trainer(cadence=0.0))
        assert s.cadence_rpm == 0.0

    def test_trainer_cadence_drops_when_pedaling_stops(self):
        # The whole point of the decay-fix story: trainer reports a real
        # cadence, then 0 a moment later. Old gate would have stuck.
        s = FusedState()
        s.ingest(_trainer(cadence=80.0), now=100.0)
        assert s.cadence_rpm == pytest.approx(80.0)
        s.ingest(_trainer(cadence=0.0), now=100.5)
        assert s.cadence_rpm == 0.0

    def test_zero_cadence_does_not_overwrite_real_csc(self):
        # CSC-priority gate still wins — a fresh CSC reading shouldn't be
        # clobbered by a trainer's parallel report.
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        s.ingest(_trainer(cadence=0.0), now=100.1)
        assert s.cadence_rpm == pytest.approx(85.0)


class TestSourcePriority:
    def test_csc_wins_over_trainer_cadence_when_fresh(self):
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        s.ingest(_trainer(cadence=70.0), now=100.5)  # within STALE_S
        assert s.cadence_rpm == pytest.approx(85.0)

    def test_trainer_cadence_takes_over_when_csc_goes_stale(self):
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        s.ingest(_trainer(cadence=70.0), now=100.0 + STALE_S + 0.1)
        assert s.cadence_rpm == pytest.approx(70.0)

    def test_cps_wins_over_trainer_power_when_fresh(self):
        s = FusedState()
        s.ingest(_cps(220), now=100.0)
        s.ingest(_trainer(power=180), now=100.5)
        assert s.power_w == pytest.approx(220.0)

    def test_trainer_power_takes_over_when_cps_stale(self):
        s = FusedState()
        s.ingest(_cps(220), now=100.0)
        s.ingest(_trainer(power=180), now=100.0 + STALE_S + 0.1)
        assert s.power_w == pytest.approx(180.0)

    def test_csc_continues_to_win_after_repeated_updates(self):
        # Regression guard: ensure the timestamp gets refreshed each ingest.
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        s.ingest(_trainer(cadence=70.0), now=100.5)
        s.ingest(_csc(86.0), now=101.5)  # refresh CSC
        s.ingest(_trainer(cadence=70.0), now=102.5)  # within STALE_S of refresh
        assert s.cadence_rpm == pytest.approx(86.0)


class TestControlAndSession:
    def test_set_gradient(self):
        s = FusedState()
        s.set_gradient(4.5)
        assert s.gradient_pct == pytest.approx(4.5)

    def test_session_start_resets_distance(self):
        s = FusedState()
        s.distance_m = 1234.5
        s.session_start()
        assert s.distance_m == 0.0

    def test_session_start_applies_masses(self):
        s = FusedState()
        s.session_start(rider_mass_kg=60.0, bike_mass_kg=7.0)
        assert s.ride_params.total_mass_kg == pytest.approx(67.0)


def _ride(s: FusedState, start: float, seconds: float, *, power=None, hz=20) -> float:
    """Run the ride clock as the bridge does; returns the time it ends at.
    With `power`, a power meter reports it before every tick."""
    now = start
    s.advance(now)
    for i in range(1, round(seconds * hz) + 1):
        now = start + i / hz
        if power is not None:
            s.ingest(_cps(power), now=now)
        s.advance(now)
    return now


class TestSimulatedRide:
    def test_power_moves_the_rider_and_distance_accumulates(self):
        s = FusedState()
        now = _ride(s, 100.0, 10, power=200)
        speed, distance = s.speed_mps, s.distance_m
        assert speed > 5
        assert 0 < distance < speed * 10  # accelerating, so below final speed x time
        _ride(s, now, 10, power=200)
        assert s.speed_mps > speed
        assert s.distance_m > distance + speed * 10

    def test_more_power_is_faster(self):
        easy, hard = FusedState(), FusedState()
        _ride(easy, 100.0, 30, power=100)
        _ride(hard, 100.0, 30, power=300)
        assert hard.speed_mps > easy.speed_mps

    def test_gradient_slows_the_rider(self):
        s = FusedState()
        now = _ride(s, 100.0, 60, power=200)
        flat = s.speed_mps
        s.set_gradient(8.0)
        _ride(s, now, 60, power=200)
        assert 0 < s.speed_mps < flat / 2

    def test_masses_matter_on_a_climb(self):
        light, heavy = FusedState(), FusedState()
        light.session_start(rider_mass_kg=55.0, bike_mass_kg=7.0)
        heavy.session_start(rider_mass_kg=95.0, bike_mass_kg=12.0)
        for s in (light, heavy):
            s.set_gradient(6.0)
            _ride(s, 100.0, 60, power=250)
        assert light.speed_mps > heavy.speed_mps * 1.3

    def test_stale_power_coasts(self):
        s = FusedState()
        now = _ride(s, 100.0, 60, power=200)
        # The meter goes silent. Its last value holds for DECAY_S…
        now = _ride(s, now, DECAY_S)
        cruising = s.speed_mps
        # …then the rider coasts: slower every second, but far from stopped.
        now = _ride(s, now, 5)
        assert s.snapshot(now_ms=0, now_s=now)["power_w"] == 0.0
        assert cruising * 0.7 < s.speed_mps < cruising
        _ride(s, now, 300)
        assert s.speed_mps == 0.0

    def test_tick_rate_does_not_change_the_ride(self):
        slow, fast = FusedState(), FusedState()
        _ride(slow, 100.0, 60, power=200, hz=4)
        _ride(fast, 100.0, 60, power=200, hz=60)
        assert slow.speed_mps == pytest.approx(fast.speed_mps, rel=0.002)
        assert slow.distance_m == pytest.approx(fast.distance_m, rel=0.002)

    def test_time_before_the_first_advance_is_not_ridden(self):
        s = FusedState(speed_mps=10.0)
        s.advance(5000.0)
        assert s.distance_m == 0.0

    def test_long_gap_is_not_ridden(self):
        # The laptop slept for an hour: no jump in distance or speed.
        s = FusedState()
        now = _ride(s, 100.0, 30, power=200)
        speed, distance = s.speed_mps, s.distance_m
        s.advance(now + 3600)
        assert (s.speed_mps, s.distance_m) == (speed, distance)
        # And the ride picks up again from there.
        s.advance(now + 3600.05)
        assert s.distance_m == pytest.approx(distance + speed * 0.05, rel=0.01)

    def test_gap_up_to_the_limit_is_ridden(self):
        s = FusedState(speed_mps=10.0)
        s.advance(100.0)
        s.advance(100.0 + MAX_ADVANCE_GAP_S)
        assert s.distance_m == pytest.approx(10.0 * MAX_ADVANCE_GAP_S, rel=0.05)


class TestPause:
    def test_pause_freezes_and_resume_continues_without_a_jump(self):
        s = FusedState()
        now = _ride(s, 100.0, 30, power=200)
        distance, speed, ridden = s.distance_m, s.speed_mps, s.ride_time_s
        assert speed > 5
        assert ridden == pytest.approx(30)

        s.paused = True
        now = _ride(s, now, 60, power=200)
        assert (s.distance_m, s.ride_time_s) == (distance, ridden)
        paused = s.snapshot(now_ms=0, now_s=now)
        assert paused["speed_mps"] == 0.0
        assert paused["power_w"] == 200.0  # sensors stay live

        s.paused = False
        assert s.snapshot(now_ms=0, now_s=now)["speed_mps"] == speed
        s.ingest(_cps(200), now=now)
        s.advance(now + 0.05)
        assert s.distance_m - distance == pytest.approx(speed * 0.05, rel=0.01)
        assert s.ride_time_s == pytest.approx(ridden + 0.05)

    def test_session_start_resets_time_and_unpauses(self):
        s = FusedState(paused=True, ride_time_s=12.0)
        s.session_start()
        assert (s.paused, s.ride_time_s) == (False, 0.0)

    def test_a_gap_is_not_riding_time(self):
        s = FusedState()
        now = _ride(s, 100.0, 5)
        s.advance(now + 60)
        assert s.ride_time_s == pytest.approx(5)


def _hill(*, loop: bool) -> Route:
    """About 1.1 km up at a steady 5 %; as a loop, back down the same way."""
    top = 0.01 * 111_319.49
    points = [TrackPoint(0, 0, 0), TrackPoint(0, 0.01, 0.05 * top)]
    if loop:
        points.append(points[0])
    return build_route(points, id="hill", name="Hill")


class TestRoute:
    """Position and gradient follow `distance_m`, whoever changes it."""

    def _snap(self, s: FusedState, distance_m: float) -> tuple[float, float]:
        s.distance_m = distance_m
        snap = s.snapshot(now_ms=0)
        assert snap["distance_m"] == distance_m
        return snap["route_position_m"], snap["gradient_pct"]

    def test_free_ride_has_no_position(self):
        s = FusedState(distance_m=500.0)
        s.set_gradient(3.0)
        assert s.route_position_m is None
        assert s.gradient_pct == 3.0

    def test_ride_starts_at_the_first_point(self):
        s = FusedState(route=_hill(loop=False))
        assert self._snap(s, 0.0) == (0.0, pytest.approx(5.0, abs=0.01))

    def test_loop_wraps_while_distance_keeps_counting(self):
        s = FusedState(route=_hill(loop=True))
        lap = s.route.total_distance_m
        assert self._snap(s, 500.0) == (500.0, pytest.approx(5.0, abs=0.01))
        assert self._snap(s, lap - 500.0) == (lap - 500.0, pytest.approx(-5.0, abs=0.01))
        assert self._snap(s, 2 * lap + 500.0) == (
            pytest.approx(500.0),
            pytest.approx(5.0, abs=0.01),
        )

    def test_end_of_a_point_to_point_route(self):
        s = FusedState(route=_hill(loop=False))
        end = s.route.total_distance_m
        assert self._snap(s, end - 1.0) == (end - 1.0, pytest.approx(5.0, abs=0.01))
        assert self._snap(s, end + 300.0) == (end, 0.0)

    def test_client_gradient_does_not_override_the_route(self):
        s = FusedState(route=_hill(loop=False), distance_m=500.0)
        s.set_gradient(-12.0)
        assert s.gradient_pct == pytest.approx(5.0, abs=0.01)

    def test_session_start_returns_to_the_start(self):
        s = FusedState(route=_hill(loop=True), distance_m=700.0)
        s.session_start()
        assert s.route_position_m == 0.0


class TestSnapshot:
    def test_snapshot_shape_matches_protocol(self):
        s = FusedState()
        s.ingest(_hr(72), now=100.0)
        s.ingest(_csc(85.0), now=100.0)
        s.speed_mps = 10.0
        snap = s.snapshot(now_ms=1234, now_s=100.1)
        assert snap == {
            "power_w": 0.0,
            "cadence_rpm": pytest.approx(85.0),
            "speed_mps": pytest.approx(10.0),
            "hr_bpm": 72,
            "distance_m": 0.0,
            "gradient_pct": 0.0,
            "route_position_m": None,
            "timestamp_ms": 1234,
        }


class TestDecay:
    """If no source has refreshed a numeric field within DECAY_S, snapshot
    reports 0. This catches stuck-value cases when a sensor goes silent or
    a parser correctly returns null."""

    def test_cadence_decays_when_no_updates(self):
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        # Look at it just before the decay window ends — still 85.
        snap = s.snapshot(now_ms=0, now_s=100.0 + DECAY_S - 0.1)
        assert snap["cadence_rpm"] == pytest.approx(85.0)
        # Past DECAY_S — decayed to 0.
        snap = s.snapshot(now_ms=0, now_s=100.0 + DECAY_S + 0.1)
        assert snap["cadence_rpm"] == 0.0

    def test_power_decays_when_no_updates(self):
        s = FusedState()
        s.ingest(_cps(220), now=100.0)
        snap = s.snapshot(now_ms=0, now_s=100.0 + DECAY_S + 0.1)
        assert snap["power_w"] == 0.0

    def test_hr_becomes_unknown_when_the_strap_goes_silent(self):
        # Not 0: the rider's heart keeps beating. But the last value, shown
        # and recorded for the rest of the ride, would be made up.
        s = FusedState()
        s.ingest(_hr(72), now=100.0)
        assert s.snapshot(now_ms=0, now_s=100.0 + HR_LOST_S - 0.1)["hr_bpm"] == 72
        assert s.snapshot(now_ms=0, now_s=100.0 + HR_LOST_S + 0.1)["hr_bpm"] is None
        s.ingest(_hr(75), now=200.0)
        assert s.snapshot(now_ms=0, now_s=200.0)["hr_bpm"] == 75

    def test_hr_without_skin_contact_is_unknown(self):
        s = FusedState()
        s.ingest(_hr(72), now=100.0)
        s.ingest(_hr(0), now=101.0)  # what straps send then
        assert s.snapshot(now_ms=0, now_s=101.0)["hr_bpm"] is None

    def test_csc_null_reading_lets_cadence_decay(self):
        # The exact failure pattern the user hit: CSC keeps notifying after
        # pedaling stops, but the parser reports rpm=null because no new
        # crank event happened. ingest() ignores nulls, so without decay
        # cadence_rpm would stick at the last good value.
        s = FusedState()
        s.ingest(_csc(85.0), now=100.0)
        s.ingest(_csc(None), now=101.0)  # null arrival; nothing to update
        s.ingest(_csc(None), now=102.0)
        s.ingest(_csc(None), now=103.0)
        snap = s.snapshot(now_ms=0, now_s=103.5)  # > DECAY_S after last real update
        assert snap["cadence_rpm"] == 0.0

    def test_csc_refresh_keeps_value_alive(self):
        # Sanity: a stream of valid CSC readings keeps cadence non-zero.
        s = FusedState()
        for i, t in enumerate([100.0, 101.0, 102.0, 103.0, 104.0]):
            s.ingest(_csc(85.0 + i), now=t)
        snap = s.snapshot(now_ms=0, now_s=104.5)
        assert snap["cadence_rpm"] == pytest.approx(89.0)


class TestDistanceIsHorizontal:
    def test_climbing_covers_less_ground_than_road(self):
        # Routes measure distance on the map, so that is what `distance_m`
        # counts: on a 20 % ramp, 1 m of road is only 0.98 m of map.
        s = FusedState(speed_mps=5.0)
        s.set_gradient(20.0)
        s.advance(now=100.0)
        s.advance(now=100.5)
        along_road = advance(5.0, 0.0, 20.0, 0.5, s.ride_params).distance_m
        assert along_road > 0
        assert s.distance_m == pytest.approx(along_road * math.cos(math.atan(0.20)))
        assert s.distance_m < along_road
