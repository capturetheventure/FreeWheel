"""Tests for finding the climbs of a road, and for knowing a road again."""

from __future__ import annotations

from dataclasses import replace

import pytest

from routes import STANDARD_ROUTE_PATHS, load_route, same_road
from routes.climbs import find_climbs


def heights(*parts: tuple[float, float]) -> list[float]:
    """A road from (metres, percent) pieces, with a height every 10 m."""
    result = [100.0]
    for length_m, pct in parts:
        for _ in range(round(length_m / 10)):
            result.append(result[-1] + pct / 10)
    return result


def climbs(*parts: tuple[float, float], loop: bool = False):
    return find_climbs(heights(*parts), 10.0, is_loop=loop)


def test_a_climb_is_where_the_road_rises():
    (climb,) = climbs((1000, 0), (1000, 6), (1000, 0))
    assert climb.name == "The climb"
    assert climb.start_m == pytest.approx(1000, abs=40)
    assert climb.end_m == pytest.approx(2000, abs=40)
    assert climb.gain_m == pytest.approx(60, abs=2)
    assert climb.average_pct == pytest.approx(6, abs=0.4)


@pytest.mark.parametrize(
    "parts",
    [
        [(300, 8)],  # too short
        [(420, 3.1)],  # not high enough
        [(2000, 2.5)],  # not steep enough
        [(3000, 0)],
    ],
)
def test_not_every_rise_is_a_climb(parts):
    assert climbs((500, 0), *parts, (500, 0)) == ()


def test_a_short_rest_belongs_to_the_climb():
    assert len(climbs((500, 0), (500, 6), (150, -1), (500, 6), (500, 0))) == 1


@pytest.mark.parametrize("rest", [(400, 0), (180, -4)], ids=["long", "deep"])
def test_a_long_or_deep_one_parts_two_climbs(rest):
    found = climbs((500, 0), (500, 6), rest, (500, 6), (500, 0))
    assert [climb.name for climb in found] == ["Climb 1", "Climb 2"]


def test_across_the_start_line_of_a_loop():
    parts = [(500, 6), (500, 0), (1000, -6), (500, 0), (500, 6)]
    (climb,) = climbs(*parts, loop=True)
    assert climb.start_m == pytest.approx(2500, abs=40)
    assert climb.end_m == pytest.approx(3500, abs=40)  # half a kilometre into the next lap
    # The same heights as a road with two ends are two climbs.
    assert len(climbs(*parts)) == 2


def test_the_noise_of_a_recording_changes_nothing():
    smooth = heights((1000, 0), (1500, 5), (1000, 0))
    noisy = [h + (0.4 if i % 3 else -0.8) for i, h in enumerate(smooth)]
    assert len(find_climbs(noisy, 10.0, is_loop=False)) == 1


def test_very_short_roads():
    assert find_climbs([1.0, 2.0], 10.0, is_loop=False) == ()
    assert find_climbs([1.0, 2.0, 1.0], 10.0, is_loop=True) == ()


def test_the_routes_that_ship():
    routes = [load_route(path) for path in STANDARD_ROUTE_PATHS]
    assert {route.id: len(route.climbs) for route in routes} == {
        "demo-loop": 1,
        "polder-ring": 0,
        "saltbush-straight": 0,
        "heather-hills": 5,
        "cuttlebone-coast": 5,
        "ember-dome": 1,
        "lantern-head": 1,
        "three-walls": 3,
        "larch-pass": 1,
        "long-way-round": 3,
    }
    # Each is itself, and none of the others.
    prints = [route.fingerprint for route in routes]
    assert [sum(same_road(a, b) for b in prints) for a in prints] == [1] * len(prints)


def test_a_road_is_known_again():
    route = load_route(STANDARD_ROUTE_PATHS[0])
    shifted = replace(route, points=tuple(replace(p, x_m=p.x_m + 4) for p in route.points))
    turned = replace(route, points=tuple(replace(p, x_m=-p.x_m) for p in route.points))
    flat = replace(route, points=tuple(replace(p, elevation_m=40.0) for p in route.points))
    assert same_road(route.fingerprint, shifted.fingerprint)
    assert same_road(route.fingerprint, replace(route, biome="coast", name="X").fingerprint)
    assert not same_road(route.fingerprint, turned.fingerprint)
    assert not same_road(route.fingerprint, flat.fingerprint)
    assert not same_road(route.fingerprint, replace(route, is_loop=False).fingerprint)


@pytest.mark.parametrize("text", ["", "loop", "loop x: 1 2 3", "from a newer version: a, b"])
def test_a_fingerprint_that_cant_be_read(text):
    assert not same_road(text, load_route(STANDARD_ROUTE_PATHS[0]).fingerprint)
