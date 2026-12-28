"""Tests for `physics` — checked against the force balance, not against the
simulation's own output."""

from __future__ import annotations

import itertools
import math

import pytest

from physics import RideParams, advance

G = 9.80665
DEFAULTS = RideParams()


def _ride(seconds, *, power=0.0, gradient=0.0, speed=0.0, params=DEFAULTS, dt=0.05):
    """Ride in ticks of `dt`; returns (final speed, total distance)."""
    distance = 0.0
    for _ in range(round(seconds / dt)):
        speed, covered = advance(speed, power, gradient, dt, params)
        distance += covered
    return speed, distance


def _power_to_hold(speed, gradient, p):
    """Closed form: pedal power that exactly balances the forces at `speed`."""
    hypotenuse = math.hypot(100.0, gradient)
    weight = p.total_mass_kg * G
    force = (
        weight * gradient / hypotenuse
        + weight * p.crr * 100.0 / hypotenuse
        + 0.5 * p.air_density_kg_m3 * p.cda_m2 * speed**2
    )
    return force * speed / p.drivetrain_efficiency


class TestSteadyState:
    @pytest.mark.parametrize("mass", [50.0, 75.0, 100.0])
    @pytest.mark.parametrize(
        ("speed", "gradient"), [(8.0, 0.0), (12.0, 0.0), (4.0, 5.0), (2.5, 10.0), (15.0, -2.0)]
    )
    def test_settles_where_forces_balance(self, speed, gradient, mass):
        params = RideParams(rider_mass_kg=mass)
        power = _power_to_hold(speed, gradient, params)
        assert power > 0
        # From below and from above: the same balance point either way.
        for start in (0.0, 2 * speed):
            final, _ = _ride(600, power=power, gradient=gradient, speed=start, params=params)
            assert final == pytest.approx(speed, rel=1e-4)

    def test_hand_worked_flat_example(self):
        # At 10 m/s on the flat, 83 kg: rolling 83·9.80665·0.004 = 3.256 N,
        # drag 0.5·1.225·0.32·100 = 19.6 N. 22.856 N · 10 m/s / 0.976 = 234.2 W.
        final, _ = _ride(600, power=234.2)
        assert final == pytest.approx(10.0, abs=0.005)

    def test_downhill_terminal_speed_without_power(self):
        # Weight component minus rolling resistance equals drag.
        final, _ = _ride(600, gradient=-6.0)
        cos = 1 / math.hypot(1, 0.06)
        expected = math.sqrt(83 * G * cos * (0.06 - 0.004) / (0.5 * 1.225 * 0.32))
        assert final == pytest.approx(expected, rel=1e-4)


class TestEnergy:
    @pytest.mark.parametrize(
        ("power", "gradient", "start"), [(250, 0, 0), (300, 8, 0), (0, -5, 0), (0, 3, 12)]
    )
    def test_work_in_equals_work_out(self, power, gradient, start):
        p = DEFAULTS
        dt = 0.05
        speed, distance, drag_work = float(start), 0.0, 0.0
        for _ in range(1200):
            speed, covered = advance(speed, power, gradient, dt, p)
            distance += covered
            drag_work += 0.5 * p.air_density_kg_m3 * p.cda_m2 * speed**2 * covered
        hypotenuse = math.hypot(100, gradient)
        climbed = distance * gradient / hypotenuse
        rolling = p.crr * p.total_mass_kg * G * distance * 100 / hypotenuse
        kinetic = 0.5 * p.total_mass_kg * (speed**2 - start**2)
        put_in = power * p.drivetrain_efficiency * 1200 * dt
        assert put_in == pytest.approx(
            kinetic + p.total_mass_kg * G * climbed + rolling + drag_work, rel=1e-9, abs=1e-6
        )

    def test_frictionless_sprint_matches_closed_form(self):
        # No losses: ½mv² = Pt, and distance is the integral of √(2Pt/m).
        p = RideParams(cda_m2=0, crr=0, drivetrain_efficiency=1)
        speed, distance = _ride(20, power=300, params=p)
        assert speed == pytest.approx(math.sqrt(2 * 300 * 20 / 83), rel=1e-9)
        assert distance == pytest.approx(2 / 3 * speed * 20, rel=0.005)


class TestMonotonicity:
    @pytest.mark.parametrize("start", [0.0, 0.01, 1.0, 10.0, 25.0])
    @pytest.mark.parametrize("dt", [0.001, 0.05, 1.0])
    def test_more_power_is_never_slower(self, start, dt):
        for gradient in (-10, 0, 2, 15, 40):
            rides = [
                _ride(20 * dt, power=w, gradient=gradient, speed=start, dt=dt)
                for w in (0, 1, 50, 200, 1500)
            ]
            for weaker, stronger in itertools.pairwise(rides):
                assert stronger[0] >= weaker[0]
                assert stronger[1] >= weaker[1]

    @pytest.mark.parametrize("start", [0.0, 0.01, 1.0, 10.0, 25.0])
    @pytest.mark.parametrize("dt", [0.001, 0.05, 1.0])
    def test_less_gradient_is_never_slower(self, start, dt):
        for power in (0, 1, 200, 1500):
            rides = [
                _ride(20 * dt, power=power, gradient=g, speed=start, dt=dt)
                for g in (40, 15, 2, 0, -10)
            ]
            for steeper, easier in itertools.pairwise(rides):
                assert easier[0] >= steeper[0]
                assert easier[1] >= steeper[1]

    def test_lighter_rider_climbs_faster(self):
        light, _ = _ride(120, power=250, gradient=8, params=RideParams(rider_mass_kg=60))
        heavy, _ = _ride(120, power=250, gradient=8, params=RideParams(rider_mass_kg=90))
        assert light > heavy * 1.3


class TestEdges:
    def test_starts_from_rest(self):
        speed, distance = advance(0.0, 200, 0.0, 0.05, DEFAULTS)
        assert 0 < speed < 1
        assert distance > 0

    def test_no_power_at_rest_stays_at_rest(self):
        # -0.3 % is shallower than Crr = 0.4 %: rolling resistance holds the bike.
        for gradient in (0.0, 5.0, -0.3):
            assert _ride(10, gradient=gradient) == (0.0, 0.0)

    def test_rolls_downhill_from_rest_without_power(self):
        speed, _ = _ride(10, gradient=-5.0)
        # Almost drag-free this early: v ≈ g·(sin - Crr·cos)·t, a little under.
        assert 4.0 < speed < 4.6

    def test_coasts_to_a_complete_stop(self):
        speeds = [8.0]
        for _ in range(300 * 20):
            speeds.append(advance(speeds[-1], 0, 0, 0.05, DEFAULTS).speed_mps)
        assert all(b <= a for a, b in itertools.pairwise(speeds))
        assert speeds[20] > 7.5  # still rolling after 1 s
        assert speeds[-1] == 0.0

    def test_coasting_distance_matches_closed_form(self):
        # Integrating m·v·dv/dx = -(F + k·v²): x = m/(2k)·ln(1 + k·v²/F).
        k = 0.5 * 1.225 * 0.32
        rolling = 83 * G * 0.004
        expected = 83 / (2 * k) * math.log(1 + k * 8.0**2 / rolling)
        _, distance = _ride(300, speed=8.0)
        assert distance == pytest.approx(expected, rel=0.005)

    def test_never_rolls_backwards_on_a_climb(self):
        speed = 5.0
        for _ in range(400):
            speed, covered = advance(speed, 0, 15, 0.05, DEFAULTS)
            assert speed >= 0
            assert covered >= 0
        assert speed == 0.0

    def test_negative_power_is_coasting(self):
        assert advance(8, -50, 0, 0.05, DEFAULTS) == advance(8, 0, 0, 0.05, DEFAULTS)

    @pytest.mark.parametrize("dt", [0.0, -1.0])
    def test_no_time_no_change(self, dt):
        assert advance(8.0, 200, 0, dt, DEFAULTS) == (8.0, 0.0)

    @pytest.mark.parametrize("gradient", [-1e300, -100, 100, 1e300])
    def test_absurd_gradients_stay_finite(self, gradient):
        # The protocol doesn't bound gradient_pct.
        speed, distance = _ride(60, power=200, gradient=gradient, speed=5)
        assert 0 <= speed < 100
        assert math.isfinite(distance)


class TestStepSize:
    @pytest.mark.parametrize("dt", [0.001, 0.01, 0.13, 0.25, 1.0, 30.0])
    def test_result_does_not_depend_on_step_size(self, dt):
        reference = _ride(30, power=250, gradient=2, dt=0.05)
        result = _ride(30, power=250, gradient=2, dt=dt)
        assert result == pytest.approx(reference, rel=0.01)

    def test_one_huge_step_lands_on_steady_state(self):
        speed, _ = advance(0.0, 234.2, 0.0, 3600.0, DEFAULTS)
        assert speed == pytest.approx(10.0, abs=0.005)
