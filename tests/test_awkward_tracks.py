"""What `routes/` makes of tracks as people upload them, see `awkward_tracks.py`."""

from __future__ import annotations

from itertools import pairwise
from math import dist, hypot, sin

import pytest

from routes import STANDARD_ROUTE_PATHS, Route, build_route, cleaning
from routes import gpx as gpx_files
from tests import awkward_tracks


def _build(name: str) -> Route:
    track = gpx_files.parse(awkward_tracks.gpx(name))
    return build_route(track.points, id=name, name=track.name or "")


@pytest.fixture(scope="module", params=awkward_tracks.TRACKS)
def route(request) -> Route:
    return _build(request.param)


def _steepest(route: Route) -> float:
    return max(abs(route.at(p.distance_m).gradient_pct) for p in route.points)


def test_every_track_becomes_a_road(route):
    steps = {round(b.distance_m - a.distance_m, 6) for a, b in pairwise(route.points)}
    assert max(steps) - min(steps) < 1e-4
    assert _steepest(route) < 15
    # The straight line between two points is as long as the road, or a little
    # shorter in a bend, but never as short as when the track turns on the spot.
    chords = [dist((a.x_m, a.y_m), (b.x_m, b.y_m)) for a, b in pairwise(route.points)]
    assert min(chords[1:-1]) > 0.35 * max(steps)


@pytest.mark.parametrize("path", STANDARD_ROUTE_PATHS, ids=lambda path: path.stem)
def test_nothing_is_wrong_with_the_shipped_routes(path):
    points = gpx_files.parse(path.read_bytes()).points
    xy = [(p.lat_deg * 111_000, p.lon_deg * 111_000) for p in points]
    heights = [p.elevation_m for p in points]
    assert cleaning.without_jumps(xy, heights) == (xy, heights)
    assert cleaning.without_stops(xy, heights) == (xy, heights)
    distance = [10.0 * i for i in range(len(points))]
    assert cleaning.without_lost_heights(distance, heights) == heights
    assert cleaning.noise(heights) < 0.3


class TestPositions:
    def test_jumps_are_left_out(self):
        route = _build("river")
        # Out and back on a path that wanders by less than 90 m.
        assert max(abs(p.y_m) for p in route.points) < 110
        assert route.total_distance_m == pytest.approx(12_130, rel=0.01)

    def test_a_dead_end_somebody_planned_stays(self):
        line = [(float(x), 0.0) for x in range(0, 600, 10)]
        track = [*line[:30], (290.0, 700.0), *line[29:]]
        heights = [5.0] * len(track)
        assert cleaning.without_jumps(track, heights) == (track, heights)

    def test_the_way_through_a_tunnel_stays(self):
        # No signal inside, but for three points at an opening.
        x = [*range(0, 500, 10), 900, 910, 920, *range(1500, 2000, 10)]
        track = [(float(v), 0.0) for v in x]
        heights = [5.0] * len(track)
        assert cleaning.without_jumps(track, heights) == (track, heights)

    def test_stops_take_no_distance(self):
        # The hills it was recorded in are this long, see `_hills`.
        assert _build("with-stops").total_distance_m == pytest.approx(5243, abs=15)

    def test_a_tight_hairpin_is_no_stop(self):
        up = [(0.0, float(y)) for y in range(0, 60, 2)]
        bend = [(5 - x, 60 + y) for x, y in awkward_tracks._arc(0, 0, 5, 0, 3.1)]
        down = [(10.0, y) for _, y in reversed(up)]
        track = [*up, *bend, *down]
        heights = [5.0] * len(track)
        assert cleaning.without_stops(track, heights) == (track, heights)


class TestHeights:
    def test_lost_ones_are_filled_in(self):
        route = _build("heights-in-parts")
        assert min(p.elevation_m for p in route.points) > 545

    @pytest.mark.parametrize("lost", [range(0, 3), range(40, 60), range(95, 100)])
    def test_wherever_they_are(self, lost):
        distance = [10.0 * i for i in range(100)]
        heights: list[float | None] = [300 + 0.4 * i for i in range(100)]
        broken = [0.0 if i in lost else e for i, e in enumerate(heights)]
        found = cleaning.without_lost_heights(distance, broken)
        assert found == [None if i in lost else e for i, e in enumerate(heights)]

    def test_a_new_level_that_lasts_is_kept(self):
        distance = [10.0 * i for i in range(200)]
        heights: list[float | None] = [100 + (30 if i >= 100 else 0) + i % 3 for i in range(200)]
        assert cleaning.without_lost_heights(distance, heights) == heights

    @pytest.mark.parametrize("up", [1, -1])
    def test_a_road_goes_through_a_hill_and_over_a_gorge(self, up):
        hill = [max(0.0, 80 - abs(i - 100) * 8) for i in range(201)]
        heights = [500 + 0.3 * i + up * h for i, h in enumerate(hill)]
        road = cleaning.through_hills(heights, 10, is_loop=False)
        assert road == pytest.approx([500 + 0.3 * i for i in range(201)], abs=0.5)

    def test_a_steep_road_stays_as_it_is(self):
        heights = [40 * sin(i / 14) for i in range(200)]  # 29 % at the steepest
        assert cleaning.through_hills(heights, 10, is_loop=False) is heights

    @pytest.mark.parametrize("is_loop", [False, True])
    def test_a_wall_becomes_a_ramp(self, is_loop):
        heights = [100.0 if i < 60 else 160.0 for i in range(1000)]
        if is_loop:
            heights[-1] = heights[0]
        road = cleaning.through_hills(heights, 10, is_loop=is_loop)
        assert max(abs(b - a) for a, b in pairwise(road)) <= 3.5 + 1e-6
        assert (road[20], road[200]) == (100, 160)
        assert not is_loop or road[0] == road[-1]

    def test_noise_does_not_become_hills(self):
        # Level but for 5 m of weather, and up to 5 m off at every point.
        route = _build("river")
        assert _steepest(route) < 3.5
        assert route.climbing_m < 70

    def test_the_line_of_a_noisy_loop_is_no_step(self):
        points = awkward_tracks.track("river")
        route = build_route(points, id="r", name="R")
        assert abs(route.at(0).gradient_pct) < 3.5


@pytest.mark.parametrize("name", ["round-the-pole", "over-the-date-line"])
def test_the_ends_of_the_map_are_nothing_special(name):
    route = _build(name)
    drawn = awkward_tracks.TRACKS[name][0]()
    start = drawn[0]
    length = sum(hypot(b[0] - a[0], b[1] - a[1]) for a, b in pairwise(drawn))
    assert route.total_distance_m == pytest.approx(length, rel=0.002)
    # Turned by nothing worth mentioning, and as large as it was drawn.
    reach = max(dist(p[:2], start[:2]) for p in drawn)
    assert max(hypot(p.x_m, p.y_m) for p in route.points) == pytest.approx(reach, rel=0.002)
