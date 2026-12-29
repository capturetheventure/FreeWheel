"""The routes that ship with FreeWheel: that the files are what the generators
write, and that the loader turns them into roads one would ride."""

from __future__ import annotations

from functools import cache
from itertools import pairwise
from math import dist
from pathlib import Path

import pytest

from routes import STANDARD_ROUTE_PATHS, Route, load_route
from routes.data import generate_demo, generate_standard

COURSES = {course.id: course for course in generate_standard.COURSES}


@cache
def _load(path: Path) -> Route:
    return load_route(path)


@pytest.fixture(params=STANDARD_ROUTE_PATHS, ids=lambda path: path.stem)
def route(request) -> Route:
    return _load(request.param)


def _gradients(route: Route) -> list[float]:
    return [route.at(p.distance_m).gradient_pct for p in route.points]


def test_every_shipped_file_is_on_offer():
    shipped = set(generate_standard.DATA.glob("*.gpx"))
    assert shipped == set(STANDARD_ROUTE_PATHS)
    assert {path.stem for path in shipped} == {"demo-loop", *COURSES}


def test_demo_file_is_what_the_generator_writes():
    assert generate_demo.OUTPUT.read_text(encoding="utf-8") == generate_demo.gpx()


@pytest.mark.parametrize("course", COURSES.values(), ids=COURSES)
def test_files_are_what_the_generator_writes(course):
    points, length, downhill = generate_standard.build(course)
    written = (generate_standard.DATA / f"{course.id}.gpx").read_text(encoding="utf-8")
    assert written == generate_standard.gpx(course, points)
    # The table of gradients means what it says, to a few percent.
    assert length / 1000 == pytest.approx(course.slopes[-1][0], rel=0.05)
    assert downhill == pytest.approx(1, abs=0.08)


def test_presentable(route):
    assert route.name
    assert route.description and len(route.description) < 100


def test_landscapes(route):
    elsewhere = {
        "larch-pass": "alpine",
        "saltbush-straight": "outback",
        "ember-dome": "outback",
        "cuttlebone-coast": "coast",
        "lantern-head": "coast",
    }
    assert route.biome == elsewhere.get(route.id, "countryside")


def test_lies_where_its_landscape_is(route):
    """Between south-west and north-east of the region, roughly."""
    regions = {
        "larch-pass": ((46.0, 11.0), (47.0, 13.0)),  # Dolomites
        "saltbush-straight": ((-26.5, 130.0), (-23.0, 135.0)),  # Australia's Red Centre
        "ember-dome": ((-26.5, 130.0), (-23.0, 135.0)),
        "cuttlebone-coast": ((-34.5, 121.0), (-33.5, 123.0)),  # around Esperance
        "lantern-head": ((-34.5, 121.0), (-33.5, 123.0)),
    }
    countryside = ((47.0, 3.0), (54.0, 11.0))  # western Europe
    (south, west), (north, east) = regions.get(route.id, countryside)
    for point in route.points[::50]:
        lat, lon = route.lat_lon(route.at(point.distance_m))
        assert south < lat < north
        assert west < lon < east


def test_closes(route):
    assert route.is_loop
    first, last = route.points[0], route.points[-1]
    assert (first.x_m, first.y_m, first.elevation_m) == (last.x_m, last.y_m, last.elevation_m)
    # The loader closes gaps by itself; here there was none to close.
    steps = [dist((a.x_m, a.y_m), (b.x_m, b.y_m)) for a, b in pairwise(route.points)]
    assert max(steps) < 10.1
    # And no kink at the seam either.
    into, out = route.at(-5).gradient_pct, route.at(5).gradient_pct
    assert into == pytest.approx(out, abs=1)


def test_gradients_are_those_of_a_road(route):
    gradients = _gradients(route)
    assert -12 < min(gradients)
    assert max(gradients) < 17
    # Per 10 m. More would feel like a kerb.
    assert max(abs(b - a) for a, b in pairwise(gradients)) < 2


def test_bends_have_a_sensible_radius(route):
    points = [(p.x_m, p.y_m) for p in route.points[:-1]]
    for i, b in enumerate(points):
        a, c = points[i - 1], points[(i + 1) % len(points)]
        area = abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2
        if area > 1e-6:
            radius = dist(a, b) * dist(b, c) * dist(a, c) / (4 * area)
            assert radius > 14, f"{radius:.1f} m at {route.points[i].distance_m:.0f} m"


def test_never_meets_itself(route):
    """The 3D world has no bridges, and needs room for a bank between two roads."""
    lap = route.total_distance_m
    cells: dict[tuple[int, int], list] = {}
    for p in route.points[:-1]:
        cells.setdefault((int(p.x_m // 40), int(p.y_m // 40)), []).append(p)
    for (cx, cy), here in cells.items():
        nearby = [
            q for dx in (-1, 0, 1) for dy in (-1, 0, 1) for q in cells.get((cx + dx, cy + dy), [])
        ]
        for p in here:
            for q in nearby:
                along = abs(p.distance_m - q.distance_m)
                if min(along, lap - along) < 100:
                    continue
                gap = dist((p.x_m, p.y_m), (q.x_m, q.y_m))
                assert gap > 30, f"{gap:.0f} m between {p.distance_m:.0f} and {q.distance_m:.0f}"


def test_smoothing_keeps_the_height():
    """What the loader makes of a route is what the generator meant."""
    for course in COURSES.values():
        points, _, _ = generate_standard.build(course)
        meant = [z for _, _, z in points]
        route = _load(generate_standard.DATA / f"{course.id}.gpx")
        ridden = [p.elevation_m for p in route.points]
        assert max(ridden) == pytest.approx(max(meant), abs=0.5)
        climbing = sum(max(0, b - a) for a, b in pairwise(meant))
        assert route.climbing_m == pytest.approx(climbing, rel=0.03)


def test_each_has_a_character_of_its_own():
    polder, saltbush, hills, cuttlebone, ember, lantern, walls, larch, long = (
        _load(generate_standard.DATA / f"{course}.gpx") for course in COURSES
    )
    assert polder.steepest_pct < 2 and polder.climbing_m < 40
    assert 12 < hills.climbing_m / (hills.total_distance_m / 1000) < 25
    assert walls.steepest_pct > 14 and walls.total_distance_m < 5000
    assert larch.climbing_m > 500
    # One climb, up to one summit.
    top = max(larch.points, key=lambda p: p.elevation_m).distance_m
    steady = [larch.at(d).gradient_pct for d in range(3000, 9500, 50)]
    assert 9000 < top < 11500 and min(steady) > 4 and max(steady) < 9.5
    assert long.total_distance_m > 45_000
    # Long straights that nobody climbs, but with crests to look over.
    assert saltbush.total_distance_m > 30_000
    assert saltbush.climbing_m / (saltbush.total_distance_m / 1000) < 10
    assert 1.5 < saltbush.steepest_pct < 4
    # Up to the dome's shoulder, once.
    assert 60 < ember.climbing_m < 200 and 5 < ember.steepest_pct < 9
    assert 5000 < max(ember.points, key=lambda p: p.elevation_m).distance_m < 9000
    # Down to several bays and over the headlands between them.
    assert _bays(cuttlebone) >= 4
    assert 10 < cuttlebone.climbing_m / (cuttlebone.total_distance_m / 1000) < 20
    # Over one headland, and down to a beach.
    assert _bays(lantern) >= 1
    assert lantern.total_distance_m < 7000 and 5 < lantern.steepest_pct < 10


def _bays(route):
    """How often a route comes down close to its lowest point, from well above it."""
    lowest = min(p.elevation_m for p in route.points)
    bays, high = 0, True
    for p in route.points:
        if p.elevation_m > lowest + 12:
            high = True
        elif high and p.elevation_m < lowest + 6:
            bays, high = bays + 1, False
    return bays
