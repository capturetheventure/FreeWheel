"""Writes the standard routes that ship with FreeWheel, except the demo loop.

    uv run python routes/data/generate_standard.py

The demo loop has a generator of its own, `generate_demo.py`. All of these are
made up, and lie in the region their landscape is like, so that a ride shows up
there on a map. The roads on that map are others: nobody can follow these. The
same code always writes the same files; a test compares the two.

A course is a plan and a height:

* **Plan.** Corners joined by straight lines, each rounded with a radius of its
  own, as a road engineer would. A slight wander is added, because real roads
  aren't drawn with a ruler, and the joints are smoothed, because a road turns
  into a bend gradually.
* **Height.** A table of gradients by distance, eased from one entry to the
  next. Tight bends are flatter than the road between them. To make a loop end
  at the height it started, the downhill parts are scaled; the tables are
  written so that this takes a few percent at most.

What to respect when changing a course (the tests check it):

* No crossings, and at least 30 m between roads that aren't next to each other
  along the route: the 3D world has no bridges.
* No bend tighter than 14 m, no gradient over 17 %.
* Slopes shorter than about 100 m disappear in the smoothing in `routes/route.py`.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from itertools import accumulate, pairwise
from math import atan2, cos, hypot, pi, sin, tan
from pathlib import Path

from routes.gpx import Biome
from routes.projection import unproject

DATA = Path(__file__).parent

# The plan is worked out in steps of this size, then thinned to the spacing of
# the points in the file.
FINE_M = 2.0
POINT_SPACING_M = 10.0
# Bends are eased in and out by averaging the line over this far to both sides.
EASING_M = 10.0

XY = tuple[float, float]


@dataclass(frozen=True)
class Course:
    id: str
    name: str
    description: str
    origin: XY  # latitude, longitude
    # x east, y north in metres, and the radius of the bend there.
    corners: list[tuple[float, float, float]]
    # (km from the start, gradient in percent). The last entry is the end.
    slopes: list[tuple[float, float]]
    start_elevation_m: float
    # Sideways, in metres, and how many times per lap. Any mix closes the loop.
    wander: list[tuple[float, int]] = field(default_factory=list)
    # Left out, the heights decide, see `routes/route.py`.
    biome: Biome | None = None


# ---------------------------------------------------------------------------
# The courses
# ---------------------------------------------------------------------------


def _ring(
    radius_m: float, waves: list[tuple[int, float, float]], corner_m: float, count: int
) -> list[tuple[float, float, float]]:
    """Corners around a wobbly circle, starting in the south and heading east.
    `waves` are (times round, share of the radius, phase). As every direction
    from the middle meets the road once, it can't cross itself."""
    result = []
    for i in range(count):
        a = 2 * pi * i / count
        r = radius_m * (1 + sum(share * sin(n * a + phase) for n, share, phase in waves))
        result.append((r * sin(a), -r * cos(a), corner_m))
    return result


def _switchbacks(
    x: float, y: float, legs: int, width_m: float, up_m: float, radius_m: float, first: int
) -> list[tuple[float, float, float]]:
    """A zigzag northwards from (x, y): `legs` ramps, each `width_m` across and
    `up_m` further north. The ramps fan out from each hairpin, which leaves room
    for the height between them. `first` is 1 to begin eastwards."""
    result = []
    side = first
    for i in range(legs):
        result.append((x + side * width_m / 2, y + (i + 0.5) * up_m, radius_m))
        side = -side
    return result


POLDER = Course(
    id="polder-ring",
    name="Polder Ring",
    description="Flat and fast: long straights and wide bends to hold a steady effort.",
    origin=(52.55, 4.92),  # north of Amsterdam
    corners=[
        (0, 0, 200),
        (1500, 40, 260),
        (2300, 420, 220),
        (2520, 1250, 240),
        (2050, 1950, 180),
        (1250, 2100, 260),
        (700, 2560, 200),
        (-250, 2620, 240),
        (-900, 2150, 200),
        (-1050, 1350, 260),
        (-820, 420, 200),
    ],
    slopes=[
        (0.0, 0.0),
        (0.7, 0.2),
        (1.5, -0.5),
        (2.3, 0.5),
        (3.0, 1.2),
        (3.5, 0.2),
        (4.0, -1.5),
        (4.8, -0.3),
        (5.6, 0.4),
        (6.3, 0.9),
        (6.9, -0.9),
        (7.7, -0.6),
        (8.5, 0.3),
        (10.0, 0.0),
    ],
    start_elevation_m=6.0,
    wander=[(3.0, 17), (1.5, 41)],
)

ROLLERS = Course(
    id="heather-hills",
    name="Heather Hills",
    description="One hill after another, none of them long. Carry your speed over the tops.",
    origin=(53.15, 9.93),  # Lüneburg Heath
    corners=_ring(
        2000,
        [(2, 0.16, 0.4), (3, 0.13, 2.2), (5, 0.07, 1.0), (11, 0.045, 0.3), (19, 0.022, 2.0)],
        75,
        76,
    ),
    slopes=[
        (0.0, 0.0),
        (0.5, 1.0),
        (0.8, 4.0),
        (1.4, 5.0),
        (1.7, 0.0),
        (2.0, -5.1),
        (2.6, -3.9),
        (2.9, 1.0),
        (3.3, 6.0),
        (3.7, 5.0),
        (4.0, -1.1),
        (4.5, -6.2),
        (4.9, -4.5),
        (5.3, 0.5),
        (5.9, 3.0),
        (6.6, 4.5),
        (7.2, 6.5),
        (7.4, 0.5),
        (7.9, -3.4),
        (8.5, -6.7),
        (9.1, -5.1),
        (9.5, 0.0),
        (9.9, 4.5),
        (10.4, 7.0),
        (10.7, 1.0),
        (11.1, -5.6),
        (11.5, -3.4),
        (11.9, 2.0),
        (12.4, 5.0),
        (12.7, 3.0),
        (13.0, -2.2),
        (13.6, -5.6),
        (14.0, -2.2),
        (14.49, 0.0),
    ],
    start_elevation_m=130.0,
    wander=[(4.0, 31), (2.0, 67)],
)

WALLS = Course(
    id="three-walls",
    name="Three Walls",
    description="A short circuit with three steep ramps, up to 16 %, and little time between them.",
    origin=(50.78, 3.66),  # Flemish Ardennes
    corners=[
        (0, 0, 60),
        (420, 10, 70),
        (690, 190, 45),
        (640, 470, 60),
        (880, 700, 50),
        (790, 960, 35),
        (480, 930, 60),
        (290, 1130, 45),
        (-60, 1090, 50),
        (-130, 830, 40),
        (110, 640, 45),
        (30, 420, 60),
        (-260, 330, 40),
        (-270, 80, 50),
    ],
    slopes=[
        (0.0, 0.0),
        (0.25, 1.0),
        (0.38, 11.0),
        (0.58, 12.0),
        (0.70, 1.0),
        (0.85, -5.0),
        (1.05, -6.0),
        (1.20, 0.0),
        (1.32, 15.0),
        (1.50, 16.0),
        (1.62, 5.0),
        (1.75, -1.0),
        (1.95, -8.0),
        (2.30, -9.0),
        (2.45, 0.0),
        (2.58, 13.0),
        (2.78, 14.0),
        (2.90, 1.0),
        (3.05, -6.0),
        (3.45, -10.0),
        (3.75, -7.0),
        (3.95, 0.0),
    ],
    start_elevation_m=70.0,
    wander=[(1.5, 13)],
)

PASS = Course(
    id="larch-pass",
    name="Larch Pass",
    description="A real mountain: 8 km up at a steady 7 to 8 %, hairpin after hairpin, "
    "and a long way down.",
    origin=(46.36, 12.16),  # Dolomites
    corners=[
        (0, 0, 150),
        (900, -60, 300),
        (1900, 40, 220),
        (2650, 130, 130),
        # Up: a first stack of hairpins, a traverse, and a second stack.
        *_switchbacks(2700, 260, 8, 420, 125, 20, 1),
        (2950, 1340, 90),
        (2720, 1660, 110),
        (2980, 1960, 90),
        *_switchbacks(2800, 2080, 9, 380, 120, 20, -1),
        (2350, 3230, 80),
        # Along the top.
        (2000, 3420, 160),
        (1500, 3330, 180),
        (1050, 3500, 140),
        # Down: wider, with fewer hairpins and longer ramps.
        (560, 3380, 60),
        (120, 3280, 26),
        (620, 3010, 26),
        (-60, 2790, 26),
        (560, 2500, 26),
        (-120, 2270, 26),
        (420, 1980, 26),
        (-300, 1740, 60),
        (-620, 1420, 80),
        (-330, 1100, 26),
        (-960, 860, 26),
        (-420, 610, 40),
        (-520, 260, 90),
        (-380, 40, 110),
    ],
    slopes=[
        (0.0, 0.0),
        (1.1, 0.5),
        (2.3, 1.5),
        (2.7, 6.0),
        (3.5, 8.0),
        (4.7, 8.5),
        (5.5, 8.0),
        (6.0, 6.0),
        (6.6, 7.5),
        (7.7, 9.0),
        (8.8, 8.5),
        (9.4, 9.0),
        (9.9, 4.0),
        (10.4, 0.5),
        (11.0, 0.0),
        (11.4, -4.5),
        (12.0, -9.0),
        (13.7, -9.6),
        (15.5, -9.0),
        (16.8, -9.0),
        (17.7, -7.9),
        (18.3, -2.3),
        (18.8, 0.0),
    ],
    start_elevation_m=880.0,
    wander=[(1.5, 47)],
    biome="alpine",
)

LONG_WAY = Course(
    id="long-way-round",
    name="The Long Way Round",
    description="Half a day in the saddle: quiet valleys, three proper climbs and open "
    "country between them.",
    origin=(48.10, 8.00),  # Black Forest
    corners=_ring(
        6900,
        [
            *[(2, 0.2, 1.1), (3, 0.1, 0.2), (5, 0.08, 2.5), (8, 0.04, 1.7)],
            *[(17, 0.018, 0.6), (29, 0.009, 2.8), (53, 0.0055, 1.2)],
        ],
        90,
        212,
    ),
    slopes=[
        (0.0, 0.0),
        (1.9, 0.8),
        (3.7, -0.6),
        (5.6, 1.0),
        (7.0, 2.0),
        (7.9, 4.5),
        (10.2, 5.5),
        (11.2, 4.0),
        (11.7, 0.0),
        (12.6, -5.1),
        (14.4, -6.4),
        (15.8, -2.5),
        (17.7, -0.6),
        (19.6, 1.0),
        (21.0, -1.3),
        (22.4, 0.5),
        (23.8, 3.0),
        (25.2, 6.0),
        (26.8, 7.0),
        (27.6, 2.0),
        (28.4, -1.3),
        (29.3, -6.4),
        (31.7, -7.0),
        (33.1, -1.3),
        (34.9, 0.5),
        (36.8, 1.5),
        (38.2, -1.9),
        (39.6, 0.5),
        (40.5, 3.5),
        (42.4, 4.5),
        (43.6, 5.0),
        (44.3, 0.0),
        (45.2, -3.8),
        (47.1, -5.1),
        (48.4, -1.9),
        (50.31, 0.0),
    ],
    start_elevation_m=240.0,
    wander=[(6.0, 83), (3.0, 211)],
)


def _crests(legs: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Slopes that go up and down by turns, with a level bit in between: `legs`
    are (kilometres, gradient in percent)."""
    slopes, km = [(0.0, 0.0)], 0.0
    for length, gradient in legs:
        slopes += [(round(km + length * share, 3), gradient) for share in (0.3, 0.7)]
        km += length
        slopes.append((round(km, 3), 0.0))
    return slopes


SALTBUSH = Course(
    id="saltbush-straight",
    name="Saltbush Straight",
    description="Straight on to the horizon: long, nearly level, and over crests that hide "
    "the road ahead.",
    origin=(-25.20, 132.70),  # Red Centre
    corners=[
        (0, 0, 420),
        (5200, 160, 1500),
        (9700, -260, 1800),
        (14800, 80, 480),
        (15650, 1400, 450),
        (14850, 2720, 500),
        (10300, 2500, 1800),
        (6000, 2960, 1500),
        (900, 2620, 600),
        (-760, 1450, 450),
    ],
    slopes=_crests(
        [
            *[(1.4, 0.3), (0.7, 1.9), (0.7, -1.8), (0.6, 2.3), (0.8, -2.0), (0.7, 2.6)],
            *[(0.6, -2.9), (1.5, 0.2), (0.9, 1.4), (0.5, -2.2), (0.6, 2.4), (0.8, -1.6)],
            *[(2.2, -0.2), (1.2, 0.8), (0.7, 2.2), (0.6, -2.5), (0.6, 2.1), (0.9, -1.7)],
            *[(1.6, 0.3), (0.8, 1.7), (0.6, -2.4), (0.6, 2.7), (0.7, -2.3), (0.6, 1.9)],
            *[(0.8, -1.7), (2.4, -0.2), (1.1, 1.2), (0.6, -2.1), (0.6, 2.5), (0.7, -2.2)],
            *[(0.7, 1.8), (0.7, -1.9), (1.6, 0.4), (0.9, -1.4), (2.1, 0.1), (2.1, -0.2)],
        ]
    ),
    start_elevation_m=410.0,
    wander=[(2.0, 7)],
    biome="outback",
)

EMBER = Course(
    id="ember-dome",
    name="Ember Dome",
    description="Across the plain to a great dome of red rock, up onto its shoulder and all "
    "the way around it.",
    origin=(-25.25, 131.30),  # Red Centre, east of Uluru
    corners=[
        (-900, 0, 300),
        (800, -120, 300),
        (560, 1900, 900),
        (300, 3440, 260),
        # Around the dome.
        (820, 3900, 420),
        (1010, 4560, 420),
        (780, 5230, 400),
        (190, 5620, 420),
        (-430, 5480, 380),
        (-900, 5010, 400),
        (-950, 4330, 420),
        (-560, 3760, 300),
        (-240, 3380, 260),
        (-1000, 1800, 900),
    ],
    slopes=[
        (0.0, 0.0),
        (1.0, 0.4),
        (1.6, 1.6),
        (2.2, -1.5),
        (2.9, 0.3),
        (3.9, 0.8),
        (4.9, 1.2),
        (5.5, 5.0),
        (6.2, 6.5),
        (6.8, 5.5),
        (7.2, 0.0),
        (7.6, -1.2),
        (8.1, -5.2),
        (8.8, -6.8),
        (9.4, -5.0),
        (10.1, -1.4),
        (10.9, 0.4),
        (11.6, -2.3),
        (12.3, 1.4),
        (13.2, -1.1),
        (14.38, 0.0),
    ],
    start_elevation_m=465.0,
    wander=[(2.5, 9), (1.0, 23)],
    biome="outback",
)

CUTTLEBONE = Course(
    id="cuttlebone-coast",
    name="Cuttlebone Coast",
    description="Always beside the sea: down to one white bay after another, and over the headlands.",
    origin=(-33.88, 121.75),  # west of Esperance
    corners=_ring(
        2450,
        [(2, 0.13, 0.9), (3, 0.1, 2.0), (5, 0.12, 0.4), (8, 0.05, 1.1), (13, 0.022, 0.7)],
        110,
        72,
    ),
    # Low where the shore steps back, high where it sticks out.
    slopes=_crests(
        [
            *[(0.9, 2.5), (2.5, -2.6), (1.4, 3.7), (1.4, -3.8), (1.2, 3.9), (0.6, -5.5)],
            *[(0.6, 4.5), (0.7, -5.7), (2.0, 4.3), (2.4, -3.6), (0.5, 2.6), (0.4, -2.9)],
            *[(0.9, 6.2), (0.8, -5.9), (1.4, 2.4)],
        ]
    ),
    start_elevation_m=36.0,
    wander=[(3.0, 37)],
    biome="coast",
)

LANTERN = Course(
    id="lantern-head",
    name="Lantern Head",
    description="Up and over a granite headland, with the sea on every side, and down to a beach.",
    origin=(-34.00, 122.15),  # east of Esperance
    corners=_ring(880, [(2, 0.22, 0.6), (3, 0.1, 1.2), (5, 0.05, 0.3)], 70, 36),
    slopes=_crests(
        [(0.5, 0.4), (1.6, 6.6), (0.6, -2.6), (0.5, 2.4), (1.4, -7.0), (0.6, 2.8), (0.8, -2.4)]
    ),
    start_elevation_m=6.0,
    wander=[(1.5, 11)],
    biome="coast",
)

COURSES = (POLDER, SALTBUSH, ROLLERS, CUTTLEBONE, EMBER, LANTERN, WALLS, PASS, LONG_WAY)


# ---------------------------------------------------------------------------
# From a course to points
# ---------------------------------------------------------------------------


def _rounded(corners: list[tuple[float, float, float]]) -> list[XY]:
    """The closed line through the corners, with an arc at each of them."""
    line: list[XY] = []
    n = len(corners)
    for i, (x, y, radius) in enumerate(corners):
        (ax, ay, _), (bx, by, _) = corners[i - 1], corners[(i + 1) % n]
        into, out = atan2(y - ay, x - ax), atan2(by - y, bx - x)
        turn = (out - into + pi) % (2 * pi) - pi
        reach = radius * tan(abs(turn) / 2)
        room = min(hypot(x - ax, y - ay), hypot(bx - x, by - y)) / 2
        if reach > room + 1e-9:
            # Two bends share a straight; neither may take more than half of it.
            reach, radius = room, room / tan(abs(turn) / 2)
        start = (x - reach * cos(into), y - reach * sin(into))
        side = 1 if turn > 0 else -1
        centre = (start[0] - side * radius * sin(into), start[1] + side * radius * cos(into))
        steps = max(1, round(abs(turn) * radius / FINE_M))
        for k in range(steps + 1):
            a = into + turn * k / steps
            line.append((centre[0] + side * radius * sin(a), centre[1] - side * radius * cos(a)))
    # Begin at the middle of the straight before the first corner.
    (ax, ay), (bx, by) = line[-1], line[0]
    middle = ((ax + bx) / 2, (ay + by) / 2)
    return [middle, *line, middle]


def _lengths(line: list[XY]) -> list[float]:
    return list(accumulate((hypot(b[0] - a[0], b[1] - a[1]) for a, b in pairwise(line)), initial=0))


def _even(line: list[XY], spacing: float) -> list[XY]:
    """The same closed line with evenly spaced points, without the last one,
    which would be the first again."""
    along = _lengths(line)
    count = round(along[-1] / spacing)
    result, i = [], 0
    for k in range(count):
        at = along[-1] * k / count
        while along[i + 1] <= at:
            i += 1
        t = (at - along[i]) / (along[i + 1] - along[i])
        a, b = line[i], line[i + 1]
        result.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return result


def _averaged(values: list[float], reach: int) -> list[float]:
    n = len(values)
    window = 2 * reach + 1
    total = sum(values[i % n] for i in range(-reach, reach + 1))
    result = []
    for i in range(n):
        result.append(total / window)
        total += values[(i + reach + 1) % n] - values[i - reach]
    return result


def _turns(ring: list[XY]) -> list[float]:
    """Curvature at every point, 1/m."""
    n = len(ring)
    span = max(1, round(6 / FINE_M))
    result = []
    for i in range(n):
        a, b, c = ring[i - span], ring[i], ring[(i + span) % n]
        turn = atan2(c[1] - b[1], c[0] - b[0]) - atan2(b[1] - a[1], b[0] - a[0])
        turn = (turn + pi) % (2 * pi) - pi
        result.append(abs(turn) / (span * FINE_M))
    return result


def _plan(course: Course) -> list[XY]:
    ring = _even(_rounded(course.corners), FINE_M)
    n = len(ring)
    # No wander where the road is already busy turning.
    calm = _averaged([max(0.0, 1 - 70 * c) for c in _turns(ring)], round(30 / FINE_M))
    moved = []
    for i, (x, y) in enumerate(ring):
        (ax, ay), (bx, by) = ring[i - 1], ring[(i + 1) % n]
        length = hypot(bx - ax, by - ay)
        aside = calm[i] * sum(size * sin(2 * pi * k * i / n) for size, k in course.wander)
        moved.append((x - (by - ay) / length * aside, y + (bx - ax) / length * aside))
    reach = round(EASING_M / FINE_M)
    xs = _averaged([x for x, _ in moved], reach)
    ys = _averaged([y for _, y in moved], reach)
    line = list(zip(xs, ys, strict=True))
    return _even([*line, line[0]], FINE_M)


def _slope_at(slopes: list[tuple[float, float]]) -> Callable[[float], float]:
    def slope(share: float) -> float:
        km = share * slopes[-1][0]
        for (d0, g0), (d1, g1) in pairwise(slopes):
            if km <= d1:
                return g0 + (g1 - g0) * (1 - cos(pi * (km - d0) / (d1 - d0))) / 2
        return slopes[-1][1]

    return slope


def _heights(course: Course, ring: list[XY], length: float) -> tuple[list[float], float]:
    """Height at every point, and the factor the downhill had to be scaled by."""
    n = len(ring)
    slope = _slope_at(course.slopes)
    # A hairpin is laid out at half the gradient of the ramps it joins.
    ease = _averaged([max(0.0, min(1.0, 50 * c - 1)) for c in _turns(ring)], round(16 / FINE_M))
    gradients = [slope((i + 0.5) / n) * (1 - 0.45 * ease[i]) for i in range(n)]
    up = sum(g for g in gradients if g > 0)
    down = -sum(g for g in gradients if g < 0)
    factor = up / down
    step = length / n
    rises = [(g if g > 0 else g * factor) / 100 * step for g in gradients]
    return list(accumulate(rises, initial=course.start_elevation_m)), factor


def build(course: Course) -> tuple[list[tuple[float, float, float]], float, float]:
    """(x, y, height) every `POINT_SPACING_M`, the last one the same as the
    first; the length; and the factor from `_heights`."""
    ring = _plan(course)
    length = _lengths([*ring, ring[0]])[-1]
    heights, factor = _heights(course, ring, length)
    every = round(POINT_SPACING_M / FINE_M)
    x0, y0 = ring[0]
    points = [(ring[i][0] - x0, ring[i][1] - y0, heights[i]) for i in range(0, len(ring), every)]
    if (len(ring) - 1) % every < every // 2:
        points.pop()  # too close to the end
    return [*points, (0.0, 0.0, heights[-1])], length, factor


def gpx(course: Course, points: list[tuple[float, float, float]]) -> str:
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="FreeWheel" xmlns="http://www.topografix.com/GPX/1/1">',
        "  <metadata><desc>Fictional course made by generate_standard.py</desc></metadata>",
        "  <trk>",
        f"    <name>{course.name}</name>",
        f"    <desc>{course.description}</desc>",
    ]
    if course.biome:
        tag = f'<biome xmlns="urn:freewheel:route">{course.biome}</biome>'
        lines.append(f"    <extensions>{tag}</extensions>")
    lines.append("    <trkseg>")
    for x, y, height in points:
        lat, lon = unproject(x, y, course.origin)
        lines.append(
            f'      <trkpt lat="{lat:.6f}" lon="{lon:.6f}"><ele>{height:.2f}</ele></trkpt>'
        )
    lines += ["    </trkseg>", "  </trk>", "</gpx>", ""]
    return "\n".join(lines)


def main() -> None:
    for course in COURSES:
        points, length, factor = build(course)
        (DATA / f"{course.id}.gpx").write_text(gpx(course, points), encoding="utf-8")
        planned = course.slopes[-1][0]
        print(
            f"{course.id}: {length / 1000:.2f} km ({planned} in the table), {len(points)} points, "
            f"downhill x{factor:.3f}"
        )


if __name__ == "__main__":
    main()
