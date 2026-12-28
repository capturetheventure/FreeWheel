"""Tests for `routes/`: GPX parsing, projection, cleaning, and lookups."""

from __future__ import annotations

import math
from itertools import pairwise

import pytest

from routes import DEMO_ROUTE_PATH, Route, RouteError, RoutePoint, build_route, gpx, load_route
from routes.gpx import TrackPoint
from routes.projection import project, unproject
from routes.route import LOOP_MAX_GAP_M, MAX_SEGMENTS, SMOOTHING_M

# Metres per degree on the equator, from the WGS84 radii. Tracks built around
# (0, 0) with these have distances we can state exactly.
M_PER_DEG_LON = math.radians(6378137.0)
M_PER_DEG_LAT = math.radians(6378137.0 * (1 - 6.69437999014e-3))


def _track(*points: tuple[float, float, float | None]) -> list[TrackPoint]:
    """(x east, y north, elevation) in metres -> raw track points."""
    return [TrackPoint(y / M_PER_DEG_LAT, x / M_PER_DEG_LON, ele) for x, y, ele in points]


def _build(*points: tuple[float, float, float | None]) -> Route:
    return build_route(_track(*points), id="test", name="Test")


def _gpx(body: str, namespace: str = ' xmlns="http://www.topografix.com/GPX/1/1"') -> str:
    return f'<?xml version="1.0"?><gpx version="1.1"{namespace}>{body}</gpx>'


def _max_gradient(route: Route) -> float:
    return max(abs(route.at(p.distance_m).gradient_pct) for p in route.points)


class TestUnproject:
    @pytest.mark.parametrize("origin", [(0.0, 0.0), (47.3, 11.4), (-54.8, -68.3), (69.6, 179.99)])
    def test_inverts_project(self, origin):
        for d_lat, d_lon in [(0, 0), (0.3, -0.4), (-0.5, 0.009), (1.0, 1.0)]:
            point = (origin[0] + d_lat, origin[1] + d_lon)
            [(x, y)] = project([point], origin)
            lat, lon = unproject(x, y, origin)
            # 1e-9 degrees is 0.1 mm. Longitude may come back wrapped.
            assert lat == pytest.approx(point[0], abs=1e-9)
            assert (lon - point[1] + 180) % 360 == pytest.approx(180, abs=1e-9)

    def test_route_knows_where_on_earth_it_is(self):
        track = [TrackPoint(47.0, 11.0), TrackPoint(47.01, 11.0), TrackPoint(47.01, 11.02)]
        route = build_route(track, id="r", name="R")
        end = route.at(route.total_distance_m)
        assert route.lat_lon(route.at(0)) == pytest.approx((47.0, 11.0), abs=1e-9)
        assert route.lat_lon(end) == pytest.approx((47.01, 11.02), abs=1e-9)


class TestGpxParse:
    def test_track_with_name_and_elevation(self):
        track = gpx.parse(
            _gpx(
                "<trk><name> Hill </name><trkseg>"
                '<trkpt lat="47.1" lon="11.2"><ele>600.5</ele><time>2026-01-01T00:00:00Z</time></trkpt>'
                '<trkpt lat="47.2" lon="-11.3"/>'
                "</trkseg></trk>"
            )
        )
        assert track.name == "Hill"
        assert track.points == [TrackPoint(47.1, 11.2, 600.5), TrackPoint(47.2, -11.3, None)]

    @pytest.mark.parametrize("namespace", ["", ' xmlns="http://www.topografix.com/GPX/1/0"'])
    def test_other_namespaces(self, namespace):
        body = '<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>'
        assert gpx.parse(_gpx(body, namespace)).points == [TrackPoint(1.0, 2.0)]

    def test_segments_are_joined_and_further_tracks_ignored(self):
        track = gpx.parse(
            _gpx(
                '<trk><trkseg><trkpt lat="1" lon="1"/></trkseg>'
                '<trkseg><trkpt lat="2" lon="2"/></trkseg></trk>'
                '<trk><trkseg><trkpt lat="3" lon="3"/></trkseg></trk>'
            )
        )
        assert [p.lat_deg for p in track.points] == [1.0, 2.0]

    def test_planned_route_is_used_when_there_is_no_track(self):
        track = gpx.parse(
            _gpx('<metadata><name>Plan</name></metadata><rte><rtept lat="1" lon="2"/></rte>')
        )
        assert track.name == "Plan"
        assert track.points == [TrackPoint(1.0, 2.0)]

    @pytest.mark.parametrize("ele", ["", "n/a", "NaN", "inf"])
    def test_broken_elevation_counts_as_missing(self, ele):
        body = f'<trk><trkseg><trkpt lat="1" lon="2"><ele>{ele}</ele></trkpt></trkseg></trk>'
        assert gpx.parse(_gpx(body)).points[0].elevation_m is None

    @pytest.mark.parametrize(
        "document",
        [
            "not xml",
            "<kml/>",
            _gpx(""),
            _gpx('<trk><trkseg><trkpt lat="1"/></trkseg></trk>'),
            _gpx('<trk><trkseg><trkpt lat="x" lon="2"/></trkseg></trk>'),
            _gpx('<trk><trkseg><trkpt lat="nan" lon="2"/></trkseg></trk>'),
            _gpx('<trk><trkseg><trkpt lat="91" lon="2"/></trkseg></trk>'),
        ],
    )
    def test_unusable_documents(self, document):
        with pytest.raises(RouteError):
            gpx.parse(document)


class TestProjection:
    def test_axes_at_the_equator(self):
        [(x, y)] = project([(0.01, 0.01)], (0.0, 0.0))
        assert x == pytest.approx(0.01 * M_PER_DEG_LON, rel=1e-6)
        assert y == pytest.approx(0.01 * M_PER_DEG_LAT, rel=1e-6)

    def test_scale_holds_20_km_north_of_the_start(self):
        # The length of a degree of longitude at 47.18 degrees north, from the
        # standard WGS84 series. Scaling by the start's latitude instead would
        # be 0.34 % too long up here.
        lat = 47.18
        expected = (
            111412.84 * math.cos(math.radians(lat))
            - 93.5 * math.cos(math.radians(3 * lat))
            + 0.118 * math.cos(math.radians(5 * lat))
        )
        (x0, y0), (x1, _) = project([(lat, 8.0), (lat, 8.01)], (47.0, 8.0))
        assert x0 == pytest.approx(0.0, abs=1e-6)
        assert y0 == pytest.approx(20_013, abs=5)
        assert x1 == pytest.approx(0.01 * expected, rel=2e-5)

    def test_across_the_date_line(self):
        [(x, _)] = project([(0.0, -179.99)], (0.0, 179.99))
        assert x == pytest.approx(0.02 * M_PER_DEG_LON, rel=1e-6)


class TestHandBuiltRoute:
    """1 km flat east, 1 km at +5 % north, 1 km at -3 % east."""

    @pytest.fixture
    def route(self) -> Route:
        return _build((0, 0, 100), (1000, 0, 100), (1000, 1000, 150), (2000, 1000, 120))

    def test_shape(self, route):
        assert not route.is_loop
        assert route.total_distance_m == pytest.approx(3000, abs=0.02)
        assert len(route.points) == 301

    @pytest.mark.parametrize(
        ("distance", "x", "y", "elevation", "gradient"),
        [
            (0, 0, 0, 100, 0),
            (500, 500, 0, 100, 0),
            (1500, 1000, 500, 125, 5),
            (1234.5, 1000, 234.5, 111.725, 5),
            (2500, 1500, 1000, 135, -3),
            (2999, 1999, 1000, 120.03, -3),
        ],
    )
    def test_lookup(self, route, distance, x, y, elevation, gradient):
        here = route.at(distance)
        assert here.distance_m == distance
        assert (here.x_m, here.y_m) == pytest.approx((x, y), abs=0.05)
        assert here.elevation_m == pytest.approx(elevation, abs=0.01)
        assert here.gradient_pct == pytest.approx(gradient, abs=0.01)

    def test_change_of_slope_is_gradual(self, route):
        # Smoothing spreads the kink at 1000 m evenly around it.
        assert route.at(1000).gradient_pct == pytest.approx(2.5, abs=0.01)
        gradients = [route.at(d).gradient_pct for d in range(900, 1101)]
        steps = [b - a for a, b in pairwise(gradients)]
        assert min(steps) > -1e-9
        assert max(steps) < 0.12

    def test_before_the_start(self, route):
        assert route.at(-10) == route.at(0)

    def test_past_the_end_the_position_stays_and_the_slope_is_gone(self, route):
        for distance in (route.total_distance_m, 5000):
            here = route.at(distance)
            assert here.distance_m == route.total_distance_m
            assert (here.x_m, here.y_m) == pytest.approx((2000, 1000), abs=0.05)
            assert here.gradient_pct == 0.0


class TestLoop:
    @pytest.fixture
    def route(self) -> Route:
        """A 4 x 500 m square: up 4 % on the second side, down on the fourth."""
        return _build((0, 0, 10), (500, 0, 10), (500, 500, 30), (0, 500, 30), (0, 0, 10))

    def test_is_closed(self, route):
        assert route.is_loop
        first, last = route.points[0], route.points[-1]
        assert last.distance_m == route.total_distance_m == pytest.approx(2000, abs=0.02)
        assert (last.x_m, last.y_m, last.elevation_m) == (
            first.x_m,
            first.y_m,
            first.elevation_m,
        )

    def test_wraps(self, route):
        lap = route.total_distance_m
        for distance in (0, 750, 1999):
            here, laps_later = route.at(distance), route.at(distance + 3 * lap)
            assert laps_later.distance_m == pytest.approx(here.distance_m)
            assert laps_later.x_m == pytest.approx(here.x_m)
            assert laps_later.gradient_pct == pytest.approx(here.gradient_pct)
        assert route.at(lap).distance_m == 0.0
        assert route.at(-10).distance_m == pytest.approx(lap - 10)

    def test_gradient_is_continuous_across_the_line(self, route):
        # Half of the -4 % of the last side: the kink sits exactly on the line.
        lap = route.total_distance_m
        assert route.at(0).gradient_pct == pytest.approx(-2.0, abs=0.02)
        assert route.at(lap - 0.01).gradient_pct == pytest.approx(-2.0, abs=0.02)

    def test_gap_is_closed_and_elevation_drift_spread_over_the_lap(self):
        # Ends 20 m short of the start and reads 5 m too high there.
        route = _build((0, 0, 100), (1000, 0, 100), (1000, 1000, 100), (0, 1000, 100), (0, 20, 105))
        assert route.is_loop
        assert route.total_distance_m == pytest.approx(4000, abs=0.02)
        assert _max_gradient(route) < 0.6

    @pytest.mark.parametrize(
        "end",
        [
            (0, LOOP_MAX_GAP_M + 5, 100),  # too far from the start
            (0, 20, 120),  # next to it, but 20 m higher
        ],
    )
    def test_not_a_loop(self, end):
        route = _build((0, 0, 100), (1000, 0, 100), (1000, 1000, 100), (0, 1000, 100), end)
        assert not route.is_loop

    def test_short_straight_track_is_not_a_loop(self):
        assert not _build((0, 0, 0), (LOOP_MAX_GAP_M * 2 + 5, 0, 0)).is_loop


class TestBiome:
    @pytest.mark.parametrize(
        ("valley", "top", "biome"),
        [
            (1100, 1500, "alpine"),
            (1101, 1500, "countryside"),  # not enough of a climb
            (1000, 1499, "countryside"),  # not high enough
            (3600, 3700, "countryside"),  # a high plain
            (450, 460, "countryside"),  # the outback and the coast have to be asked for
        ],
    )
    def test_follows_from_the_heights(self, valley, top, biome):
        # Level at both ends, further than the smoothing reaches.
        route = _build((0, 0, valley), (200, 0, valley), (6000, 0, top), (6200, 0, top))
        assert route.biome == biome

    @pytest.mark.parametrize(
        ("named", "biome"),
        [
            ("alpine", "alpine"),
            ("outback", "outback"),
            ("coast", "coast"),
            ("moon", None),
            ("", None),
        ],
    )
    def test_is_read_from_the_track(self, named, biome):
        extensions = f'<extensions><f:biome xmlns:f="urn:x">{named}</f:biome></extensions>'
        track = '<trkseg><trkpt lat="1" lon="2"/></trkseg>'
        assert gpx.parse(_gpx(f"<trk>{extensions}{track}</trk>")).biome == biome
        # Elsewhere it isn't the track's.
        assert gpx.parse(_gpx(f"{extensions}<trk>{track}</trk>")).biome is None

    def test_named_one_comes_first(self):
        track = _track((0, 0, 5), (500, 0, 5))
        assert build_route(track, id="t", name="T", biome="alpine").biome == "alpine"


class TestCleaning:
    def test_noisy_elevation_gives_a_believable_gradient(self):
        # A steady 4 % climb recorded every 5 m in whole metres of elevation:
        # point to point that reads as 0 % or 20 %.
        points = [(d, 0, float(round(d * 0.04))) for d in range(0, 2001, 5)]
        naive = [100 * (b[2] - a[2]) / 5 for a, b in pairwise(points)]
        assert max(naive) == pytest.approx(20)

        route = _build(*points)
        inner = [route.at(d).gradient_pct for d in range(100, 1900, 10)]
        assert min(inner) > 3
        assert max(inner) < 5

    def test_isolated_spike_is_removed(self):
        points = [(d, 0, 500.0) for d in range(0, 1001, 20)]
        points[25] = (500, 0, 0.0)  # signal lost
        route = _build(*points)
        assert _max_gradient(route) == pytest.approx(0.0, abs=1e-9)

    def test_repeated_points_are_dropped(self):
        # Standing still: same spot, elevation wandering.
        route = _build((0, 0, 10), (0, 0, 10), (500, 0, 10), (500, 0.2, 13), (1000, 0, 10))
        assert route.total_distance_m == pytest.approx(1000, abs=0.02)
        assert _max_gradient(route) == pytest.approx(0.0, abs=1e-9)

    def test_missing_elevation_is_interpolated(self):
        route = _build((0, 0, None), (500, 0, 10), (1000, 0, None), (1500, 0, 30), (2000, 0, None))
        assert route.at(0).elevation_m == pytest.approx(10)
        assert route.at(1000).elevation_m == pytest.approx(20, abs=0.01)
        assert route.at(1000).gradient_pct == pytest.approx(2, abs=0.01)
        assert route.at(1900).elevation_m == pytest.approx(30)

    def test_no_elevation_at_all_is_flat(self):
        route = _build((0, 0, None), (1000, 0, None))
        assert {p.elevation_m for p in route.points} == {0.0}

    def test_slope_reaches_the_ends(self):
        # Smoothing must not level the road off where it runs out of data.
        route = _build((0, 0, 0), (1000, 0, 60))
        assert route.at(0).gradient_pct == pytest.approx(6, abs=0.01)
        assert route.at(999).gradient_pct == pytest.approx(6, abs=0.01)
        assert route.points[-1].elevation_m == pytest.approx(60)

    def test_spacing_is_even_and_strictly_increasing(self):
        route = _build((0, 0, 0), (1234.5, 0, 0))
        steps = [b.distance_m - a.distance_m for a, b in pairwise(route.points)]
        assert route.points[0] == RoutePoint(0.0, 0.0, 0.0, 0.0)
        assert min(steps) == pytest.approx(max(steps), abs=1e-6)
        assert steps[0] == pytest.approx(10, abs=0.1)

    def test_long_route_gets_wider_spacing_not_more_points(self):
        route = _build((0, 0, 0), (200_000, 0, 1000))
        assert len(route.points) == MAX_SEGMENTS + 1
        assert route.at(100_000).gradient_pct == pytest.approx(0.5, abs=0.01)

    @pytest.mark.parametrize("points", [[], [(0, 0, 0)], [(0, 0, 0), (SMOOTHING_M, 0, 0)]])
    def test_too_short(self, points):
        with pytest.raises(RouteError):
            _build(*points)


class TestLoadRoute:
    def test_demo_route(self):
        route = load_route(DEMO_ROUTE_PATH)
        assert (route.id, route.name) == ("demo-loop", "FreeWheel Demo Loop")
        assert route.is_loop
        assert 3000 < route.total_distance_m < 8000
        gradients = [route.at(p.distance_m).gradient_pct for p in route.points]
        assert 7 < max(gradients) < 12
        assert -12 < min(gradients) < -7
        elevations = [p.elevation_m for p in route.points]
        assert max(elevations) - min(elevations) > 80

    def test_name_falls_back_to_the_file_name(self, tmp_path):
        path = tmp_path / "sunday.gpx"
        path.write_text(
            _gpx('<trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon="0.01"/></trkseg></trk>')
        )
        route = load_route(path)
        assert (route.id, route.name) == ("sunday", "sunday")

    def test_error_names_the_file(self, tmp_path):
        path = tmp_path / "broken.gpx"
        path.write_text("<gpx>")
        with pytest.raises(RouteError, match=r"broken\.gpx"):
            load_route(path)
