"""The road itself: cleaning a raw track, and lookups by distance.

`build_route` turns raw track points into a `Route`:

    1. Project to local metres. Drop repeated points, and those recorded in a
       wrong place or while standing (`routes/cleaning.py`).
    2. Throw out elevations from a lost signal, and fill in missing ones.
    3. Decide whether it is a loop, and if so close it.
    4. Resample to an even spacing.
    5. Smooth the elevation, and take the road through hills, not over them.

All distances are horizontal, so gradient is rise over run and `distance_m`
is a few tenths of a percent shorter than the road surface on steep climbs
(0.5 % at a 10 % gradient).
"""

from __future__ import annotations

from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from itertools import pairwise
from math import hypot
from pathlib import Path

from routes import cleaning, gpx
from routes.climbs import CELL_M, Climb, find_climbs
from routes.gpx import Biome, RouteError, TrackPoint
from routes.projection import project, unproject
from routes.shape import fingerprint

# Distance between resampled points. At 10 m the straight line between two
# points cuts a corner of 15 m radius (a tight hairpin) by 0.8 m, which is
# still on the road, and a 40 km route is a 300 kB message. 5 m would double
# the message without adding real detail: GPS tracks aren't that accurate.
SPACING_M = 10.0

# Long routes get a wider spacing instead of a bigger message. This many
# points stay below 1 MiB of JSON, the default size limit for one message in
# Python's `websockets`. 100 km still fits at 10 m; 200 km gets 20 m.
MAX_SEGMENTS = 10_000

# Elevation is averaged over this far in both directions, with weights falling
# linearly to zero. A steady slope passes through unchanged, and a change of
# slope is spread over 100 m. Recorded elevation often comes in steps of 1 m,
# and such a step between points 10 m apart would read as a 10 % gradient;
# smoothed, it peaks at 2 %. Wider would start to flatten real short ramps.
SMOOTHING_M = 50.0

# Heights that are metres off from one point to the next need more. After this
# much smoothing, 1 m of such noise is left as 1.3 % of gradient, and what is
# left shrinks with the power 1.5 of the reach.
NOISE_LEFT_PCT = 1.0
NOISE_PCT_PER_M = 1.26
MAX_SMOOTHING_M = 200.0

# Closer than this to the previous point means standing still, not riding.
MIN_POINT_GAP_M = 1.0

# A route is a loop when it ends where it started: a ride from home rarely
# stops on the exact spot, and GPS is off by a few metres at both ends. The
# elevation limit keeps the bottom and top of a hairpin climb apart, while
# leaving room for a barometer drifting with the weather. The gap must also
# be small next to the route, or every very short track would be a loop.
LOOP_MAX_GAP_M = 50.0
LOOP_MAX_ELEVATION_GAP_M = 15.0
LOOP_MAX_GAP_FRACTION = 0.1

# Below this there is nothing to ride, or to smooth.
MIN_LENGTH_M = 100.0

# Beyond this the points are 30 m apart, the shape of the bends is lost, and it
# is more likely a flight or two far apart points than a day on a bike.
MAX_LENGTH_M = 300_000.0

# A climb's steepness is taken over this far: one steep metre isn't a climb.
STEEPEST_OVER_M = 100.0

# A route whose file doesn't name a biome is alpine if it goes up into the high
# mountains and up a mountain to get there. Height alone would make a town on a
# high plain alpine, climbing alone every long ride through hills. The web
# client's mock has the same rule.
ALPINE_FROM_M = 1500.0
ALPINE_RISE_M = 400.0


@dataclass(frozen=True)
class RoutePoint:
    distance_m: float
    x_m: float
    y_m: float
    elevation_m: float


@dataclass(frozen=True)
class RoutePosition:
    """What the road is like at one spot."""

    distance_m: float  # along the route: wrapped on a loop, clamped otherwise
    x_m: float
    y_m: float
    elevation_m: float
    gradient_pct: float


@dataclass(frozen=True)
class Route:
    """Evenly spaced points from distance 0 to `total_distance_m`.

    On a loop the last point is the first one again (same x, y and elevation),
    so drawing a line through `points` always gives the whole road.
    """

    id: str
    name: str
    is_loop: bool
    points: tuple[RoutePoint, ...]
    # Latitude and longitude in degrees of the spot where x and y are 0.
    origin: tuple[float, float]
    description: str | None = None
    # What the land looks like. Only for showing: it doesn't change the ride.
    biome: Biome = "countryside"

    @property
    def total_distance_m(self) -> float:
        return self.points[-1].distance_m

    @property
    def climbing_m(self) -> float:
        """Everything that goes up, once round or from end to end."""
        return sum(max(0.0, b.elevation_m - a.elevation_m) for a, b in pairwise(self.points))

    @property
    def steepest_pct(self) -> float:
        """The steepest 100 m uphill; 0 if it never goes up. The web client works
        it out the same way for the route it has loaded."""
        steepest, back = 0.0, 0
        for p in self.points:
            while p.distance_m - self.points[back + 1].distance_m >= STEEPEST_OVER_M:
                back += 1
            run = p.distance_m - self.points[back].distance_m
            if run >= STEEPEST_OVER_M:
                rise = p.elevation_m - self.points[back].elevation_m
                steepest = max(steepest, 100.0 * rise / run)
        return steepest

    @cached_property
    def climbs(self) -> tuple[Climb, ...]:
        """Those worth a time, in the order of the road."""
        cells = max(1, round(self.total_distance_m / CELL_M))
        cell_m = self.total_distance_m / cells
        return find_climbs(self.profile(cells + 1), cell_m, is_loop=self.is_loop)

    @cached_property
    def fingerprint(self) -> str:
        return fingerprint(self)

    def profile(self, count: int) -> list[float]:
        """`count` elevations at even distances from the start to the end."""
        distances = [p.distance_m for p in self.points]
        elevations = [p.elevation_m for p in self.points]
        at = [self.total_distance_m * i / (count - 1) for i in range(count)]
        return _interpolate(distances, elevations, at)

    def at(self, distance_m: float) -> RoutePosition:
        """Look up the road after riding `distance_m` from the start.

        On a loop any distance is valid and wraps around. Otherwise the
        position stops at either end, and the gradient there is 0: with the
        rider parked at the end, the final slope must not keep acting on them.
        """
        total = self.total_distance_m
        if self.is_loop:
            position = distance_m % total
        else:
            position = min(max(distance_m, 0.0), total)

        step = total / (len(self.points) - 1)
        i = min(int(position / step), len(self.points) - 2)
        t = position / step - i
        a, b = self.points[i], self.points[i + 1]
        off_the_end = not self.is_loop and not 0 <= distance_m < total
        return RoutePosition(
            distance_m=position,
            x_m=_lerp(a.x_m, b.x_m, t),
            y_m=_lerp(a.y_m, b.y_m, t),
            elevation_m=_lerp(a.elevation_m, b.elevation_m, t),
            # Blending between points avoids a step in trainer resistance
            # every 10 m.
            gradient_pct=0.0
            if off_the_end
            else _lerp(self._gradient_at_point(i), self._gradient_at_point(i + 1), t),
        )

    def lat_lon(self, position: RoutePosition) -> tuple[float, float]:
        """Latitude and longitude in degrees of a position from `at`."""
        return unproject(position.x_m, position.y_m, self.origin)

    def _gradient_at_point(self, i: int) -> float:
        """Slope through the neighbours on both sides, in percent."""
        last = len(self.points) - 1
        if self.is_loop:
            # Point `last` is point 0 again, so it doesn't count as a neighbour.
            before, after, segments = (i - 1) % last, (i + 1) % last, 2
        else:
            before, after = max(i - 1, 0), min(i + 1, last)
            segments = after - before
        rise = self.points[after].elevation_m - self.points[before].elevation_m
        return 100.0 * rise / (segments * self.total_distance_m / last)


def load_route(path: Path) -> Route:
    """Read a GPX file. Raises `RouteError` if there is no usable route in it."""
    try:
        track = gpx.parse(path.read_bytes())
        return build_route(
            track.points,
            id=path.stem,
            name=track.name or path.stem,
            description=track.description,
            biome=track.biome,
        )
    except RouteError as e:
        raise RouteError(f"{path}: {e}", e.problem) from e


def build_route(
    track: Sequence[TrackPoint],
    *,
    id: str,
    name: str,
    description: str | None = None,
    biome: Biome | None = None,
) -> Route:
    """Clean, close, resample and smooth a raw track. Without a `biome` its
    heights decide. Raises `RouteError`."""
    if not track:
        raise RouteError("the track is empty", "no_track")
    origin = (track[0].lat_deg, track[0].lon_deg)
    xy = project(((p.lat_deg, p.lon_deg) for p in track), origin)
    xy, raw_elevation = cleaning.without_jumps(xy, [p.elevation_m for p in track])
    xy, raw_elevation = cleaning.without_stops(*_drop_repeats(xy, raw_elevation))
    distance = _cumulative_distance(xy)
    if distance[-1] < MIN_LENGTH_M:
        raise RouteError(
            f"only {distance[-1]:.0f} m long; need at least {MIN_LENGTH_M:.0f} m", "too_short"
        )
    if distance[-1] > MAX_LENGTH_M:
        raise RouteError(
            f"{distance[-1] / 1000:.0f} km long; at most {MAX_LENGTH_M / 1000:.0f} km are possible",
            "too_long",
        )
    elevation = _fill_missing(distance, cleaning.without_lost_heights(distance, raw_elevation))

    is_loop = _is_loop(xy, distance, elevation)
    if is_loop:
        xy, distance, elevation = _close_loop(xy, distance, elevation)

    # Whole centimetres, so that the total and the positions derived from it
    # agree exactly with the rounded numbers sent to clients.
    total = round(distance[-1], 2)
    segments = min(max(round(total / SPACING_M), 1), MAX_SEGMENTS)
    step = total / segments
    samples = [i * step for i in range(segments)] + [total]
    # Sampled on the unrounded length, so the last point is the exact end.
    raw_samples = [i / segments * distance[-1] for i in range(segments + 1)]
    xs = _interpolate(distance, [x for x, _ in xy], raw_samples)
    ys = _interpolate(distance, [y for _, y in xy], raw_samples)
    elevation = _interpolate(distance, elevation, raw_samples)
    smoothed = _smooth(elevation, step, is_loop, _reach_for(cleaning.noise(elevation)))
    elevation = cleaning.through_hills(smoothed, step, is_loop)
    if elevation is not smoothed:
        elevation = _smooth(elevation, step, is_loop, SMOOTHING_M)
    return Route(
        id=id,
        name=name,
        is_loop=is_loop,
        points=tuple(RoutePoint(*p) for p in zip(samples, xs, ys, elevation, strict=True)),
        origin=origin,
        description=description,
        biome=biome or _biome_for(elevation),
    )


def _biome_for(elevation: list[float]) -> Biome:
    highest = max(elevation)
    if highest >= ALPINE_FROM_M and highest - min(elevation) >= ALPINE_RISE_M:
        return "alpine"
    return "countryside"


# ---------------------------------------------------------------------------
# Cleaning steps
# ---------------------------------------------------------------------------

_XY = tuple[float, float]


def _drop_repeats(
    xy: list[_XY], elevation: list[float | None]
) -> tuple[list[_XY], list[float | None]]:
    kept_xy, kept_elevation = [xy[0]], [elevation[0]]
    for point, ele in zip(xy[1:], elevation[1:], strict=True):
        if _gap(kept_xy[-1], point) >= MIN_POINT_GAP_M:
            kept_xy.append(point)
            kept_elevation.append(ele)
        elif kept_elevation[-1] is None:
            kept_elevation[-1] = ele
    return kept_xy, kept_elevation


def _fill_missing(distance: list[float], elevation: list[float | None]) -> list[float]:
    """Straight line between known neighbours, level beyond the outermost
    ones. A track with no elevation at all becomes a flat road at 0 m."""
    known = [(d, e) for d, e in zip(distance, elevation, strict=True) if e is not None]
    if not known:
        return [0.0] * len(distance)
    known_distance, known_elevation = zip(*known, strict=True)
    return _interpolate(known_distance, known_elevation, distance)


def _is_loop(xy: list[_XY], distance: list[float], elevation: list[float]) -> bool:
    gap = _gap(xy[0], xy[-1])
    return (
        gap <= LOOP_MAX_GAP_M
        and gap <= LOOP_MAX_GAP_FRACTION * distance[-1]
        and abs(elevation[-1] - elevation[0]) <= LOOP_MAX_ELEVATION_GAP_M
    )


def _close_loop(
    xy: list[_XY], distance: list[float], elevation: list[float]
) -> tuple[list[_XY], list[float], list[float]]:
    """Make the road end exactly where it starts.

    A few metres of elevation mismatch would be a wall if put into the short
    closing piece, so it is spread evenly over the whole route instead, where
    it changes the gradient by a fraction of a percent.
    """
    end = cleaning.at_end(distance, elevation)
    start = cleaning.at_end([-d for d in reversed(distance)], elevation[::-1])
    mismatch = end - start
    elevation = [e - mismatch * d / distance[-1] for d, e in zip(distance, elevation, strict=True)]
    if _gap(xy[0], xy[-1]) < MIN_POINT_GAP_M:
        xy = [*xy[:-1], xy[0]]
    else:
        xy = [*xy, xy[0]]
        elevation.append(elevation[0])
    elevation[-1] = elevation[0]
    return xy, _cumulative_distance(xy), elevation


def _reach_for(noise_m: float) -> float:
    """How far to smooth elevations that are this far off, each on its own."""
    wanted = SMOOTHING_M * (NOISE_PCT_PER_M * noise_m / NOISE_LEFT_PCT) ** (2 / 3)
    return min(max(wanted, SMOOTHING_M), MAX_SMOOTHING_M)


def _smooth(elevation: list[float], step: float, is_loop: bool, reach_m: float) -> list[float]:
    """Triangular moving average reaching `reach_m` to both sides."""
    last = len(elevation) - 1

    def value(i: int) -> float:
        if is_loop:
            return elevation[i % last]
        # Continue past an end by mirroring the road through the end point:
        # a slope running into the end carries on instead of levelling off.
        if i < 0:
            return 2 * elevation[0] - elevation[min(-i, last)]
        if i > last:
            return 2 * elevation[last] - elevation[max(2 * last - i, 0)]
        return elevation[i]

    reach = int(reach_m / step)
    weights = [(k, 1 - abs(k) * step / reach_m) for k in range(-reach, reach + 1)]
    total = sum(w for _, w in weights)
    return [sum(w * value(i + k) for k, w in weights) / total for i in range(last + 1)]


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------


def _gap(a: _XY, b: _XY) -> float:
    return hypot(b[0] - a[0], b[1] - a[1])


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _cumulative_distance(xy: list[_XY]) -> list[float]:
    distance = [0.0]
    for a, b in pairwise(xy):
        distance.append(distance[-1] + _gap(a, b))
    return distance


def _interpolate(xs: Sequence[float], ys: Sequence[float], at: Sequence[float]) -> list[float]:
    """Piecewise linear through (xs, ys), constant outside. `xs` must increase."""
    result = []
    for x in at:
        i = bisect_right(xs, x)
        if i == 0:
            result.append(ys[0])
        elif i == len(xs):
            result.append(ys[-1])
        else:
            t = (x - xs[i - 1]) / (xs[i] - xs[i - 1])
            result.append(_lerp(ys[i - 1], ys[i], t))
    return result
