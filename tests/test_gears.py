"""Virtual gears: what they feel like, whatever the road."""

from __future__ import annotations

from itertools import pairwise

import pytest

from physics import RideParams
from physics.gears import MAX_GEARED_GRADIENT_PCT, Drivetrain, geared_gradient

PARAMS = RideParams()
GEARS = Drivetrain()
ROADS = [-15.0, -5.0, -1.0, 0.0, 0.5, 2.0, 5.0, 8.0, 12.0, 18.0, 25.0]


def felt(gradient_pct: float, gear: int) -> float:
    return geared_gradient(gradient_pct, GEARS.relative(gear), PARAMS)


@pytest.mark.parametrize("road", ROADS)
def test_the_neutral_gear_changes_nothing(road):
    assert felt(road, GEARS.neutral_gear) == pytest.approx(road)


@pytest.mark.parametrize("road", ROADS)
def test_a_bigger_gear_is_never_easier(road):
    felt_by_gear = [felt(road, gear) for gear in range(1, GEARS.count + 1)]
    assert all(harder >= easier for easier, harder in pairwise(felt_by_gear))


@pytest.mark.parametrize("gear", [1, 6, 12, 18, 24])
def test_a_steeper_road_is_never_easier_and_never_jumps(gear):
    climb = [felt(tenths / 10, gear) for tenths in range(-200, 300)]
    for before, after in pairwise(climb):
        assert 0 <= after - before <= 0.1 * GEARS.relative(24) + 1e-9


def test_every_shift_near_neutral_can_be_felt_on_the_flat():
    # A trainer gets no change below 0.1 %, and riders don't notice much less.
    for gear in range(8, GEARS.count):
        assert 0.15 < felt(0, gear + 1) - felt(0, gear) < 0.8


def test_the_extremes_stay_usable():
    # The easiest gear makes a wall as light as the flat, but still not a descent ...
    assert 0 < felt(15, 1) < 1
    # ... and one that real bikes have is a few shifts away.
    assert 2 < felt(15, 4) < 4
    # On the flat it has no more to give than taking the resistance away.
    assert -2.1 < felt(0, 1) < 0
    # The hardest one is hard on the flat but not a wall.
    assert 5 < felt(0, 24) < 8
    # On a climb, gears stop at a limit that the road alone may still exceed.
    assert felt(12, 24) == MAX_GEARED_GRADIENT_PCT
    assert felt(25, 24) == 25


def test_one_gear_up_costs_what_the_bigger_gear_costs_on_a_real_bike():
    """Same cadence, 5 % bigger gear, on the flat at the reference speed."""
    from physics.gears import REFERENCE_SPEED_MPS as V
    from physics.simulation import G

    def road_power(speed: float) -> float:
        drag = 0.5 * PARAMS.air_density_kg_m3 * PARAMS.cda_m2 * speed**2
        return (PARAMS.total_mass_kg * G * PARAMS.crr + drag) * speed

    extra_force = geared_gradient(0, 1.05, PARAMS) / 100 * PARAMS.total_mass_kg * G
    assert extra_force * V == pytest.approx(road_power(1.05 * V) - road_power(V), rel=0.06)


def test_drivetrain_from_any_list_of_ratios():
    drivetrain = Drivetrain.of([50 / 25, 34 / 34, 50 / 11, 34 / 17])
    assert drivetrain.ratios == (1.0, 2.0, 50 / 11)
    assert drivetrain.neutral_gear == 2
    assert [drivetrain.clamp(g) for g in (-3, 2, 9)] == [1, 2, 3]


@pytest.mark.parametrize("ratios", [[], [2.0], [0.0, 1.0], [1.0, 40.0], [2.0, float("nan")]])
def test_impossible_drivetrains_are_refused(ratios):
    with pytest.raises(ValueError):
        Drivetrain.of(ratios)
