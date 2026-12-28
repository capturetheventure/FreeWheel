"""Tracks like those people really upload, awkward on purpose.

The routes that ship with FreeWheel are drawn by an engineer: wide bends, no
crossings, clean heights. A recorder or a route planner isn't that kind. These
tracks are made up, but each has the troubles of a kind of real one: hairpins
close above one another, corners at right angles, stops, jumps, noise.

`tests/test_awkward_tracks.py` checks what `routes/` makes of them. To look at
one in the 3D world, write them as files and add one in the routes panel:

    uv run python -m tests.awkward_tracks some/folder
"""

from __future__ import annotations

import sys
from collections.abc import Callable
from itertools import pairwise
from math import cos, exp, hypot, pi, sin
from pathlib import Path
from random import Random

from routes.gpx import TrackPoint
from routes.projection import unproject

# x east, y north, height; all in metres. No height where the file has none.
Point = tuple[float, float, float | None]
Line = list[tuple[float, float]]
Height = Callable[[float], float]


# ---------------------------------------------------------------------------
# Drawing and recording
# ---------------------------------------------------------------------------


def _walk(line: Line, spacing: float) -> list[tuple[float, float, float]]:
    """(x, y, distance) every `spacing` metres along a line, its end included."""
    result, travelled, due = [], 0.0, 0.0
    for (ax, ay), (bx, by) in pairwise(line):
        length = hypot(bx - ax, by - ay)
        while due < travelled + length:
            t = (due - travelled) / length
            result.append((ax + (bx - ax) * t, ay + (by - ay) * t, due))
            due += spacing
        travelled += length
    return [*result, (*line[-1], travelled)]


def _arc(x: float, y: float, radius: float, start: float, turn: float, steps: int = 12) -> Line:
    """Round (x, y), angles counterclockwise from east."""
    angles = [start + turn * i / steps for i in range(steps + 1)]
    return [(x + radius * cos(a), y + radius * sin(a)) for a in angles]


def _record(
    line: Line,
    height: Height,
    *,
    spacing: float,
    seed: int,
    drift: float = 0.0,
    height_noise: float = 0.0,
) -> list[Point]:
    """As a recorder on the handlebar has it. The position is off by up to about
    `drift` metres and slowly wanders; heights are off by up to `height_noise`,
    each on its own."""
    random = Random(seed)
    phases = [random.uniform(0, 2 * pi) for _ in range(4)]
    result: list[Point] = []
    for x, y, d in _walk(line, spacing):
        off_x = drift * (0.6 * sin(d / 71 + phases[0]) + 0.4 * sin(d / 23 + phases[1]))
        off_y = drift * (0.6 * sin(d / 83 + phases[2]) + 0.4 * sin(d / 29 + phases[3]))
        noise = random.uniform(-height_noise, height_noise)
        result.append((x + off_x, y + off_y, height(d) + noise))
    return result


# ---------------------------------------------------------------------------
# The tracks
# ---------------------------------------------------------------------------


def stacked_pass() -> list[Point]:
    """Ten short ramps at 11 %, as close above one another as on a real mountain,
    then a road that runs through a hill: a planner that knows only the surface
    takes it 70 m up and down again."""
    line: Line = [(0, -600), (0, 0)]
    for n in range(10):
        x, y = (130.0, 10 + 30 * n) if n % 2 == 0 else (0.0, 10 + 30 * n)
        line += _arc(x, y, 10, -pi / 2, pi if n % 2 == 0 else -pi)
    line += [(-60, 305), (-250, 340), (-420, 480), (-1500, 900)]

    def height(d: float) -> float:
        climb = 1300 + 0.11 * min(max(d - 300, 0), 2100)
        hill = 70 * exp(-(((d - 3100) / 90) ** 2))
        return climb + hill

    return _record(line, height, spacing=7, seed=1, drift=1.5)


def town() -> list[Point]:
    """Short blocks and right angles, round a figure of eight that crosses
    itself twice, once a few metres higher by the recorder's account."""
    line: Line = [
        *((0, 0), (0, 210), (90, 210), (90, 330), (240, 330), (240, 210), (330, 210)),
        *((330, 90), (180, 90), (180, 420), (420, 420), (420, 270), (510, 270), (510, 0)),
        *((390, 0), (390, 150), (-120, 150), (-120, 60), (-210, 60), (-210, -90), (0, -90), (0, 0)),
    ]
    return _record(
        line, lambda d: 212 + 3 * sin(d / 340), spacing=9, seed=2, drift=2, height_noise=1
    )


def river() -> list[Point]:
    """Out and back on a flat path. The height is several metres off from one
    point to the next, and changes with the weather meanwhile. The position jumps
    away now and then: for a single point, and once for a few in a row."""
    out: Line = [(x, 60 * sin(x / 420) + 25 * sin(x / 130)) for x in range(0, 6001, 20)]
    back: Line = [(x, y + 4) for x, y in reversed(out)]
    track = _record(
        out + back, lambda d: 48 + 5 * sin(d / 1910), spacing=8, seed=3, drift=2, height_noise=5
    )
    for at, count, dx, dy in [
        (150, 1, 60, -45),
        (420, 1, -20, 130),
        (700, 3, 90, 70),
        (980, 1, 400, 900),
        (1200, 5, -35, 60),
    ]:
        for i in range(at, at + count):
            x, y, ele = track[i]
            track[i] = (x + dx, y + dy, ele)
    return track


def long_day() -> list[Point]:
    """230 km over plains and two passes."""
    line: Line = [
        (x, 6000 * sin(x / 17000) + 900 * sin(x / 2300) + 120 * sin(x / 410))
        for x in range(0, 199_001, 40)
    ]

    def height(d: float) -> float:
        passes = sum(1100 * exp(-(((d - at) / 9000) ** 2)) for at in (80_000, 150_000))
        return 350 + passes + 40 * sin(d / 2900) + 6 * sin(d / 510)

    return _record(line, height, spacing=25, seed=4, drift=2, height_noise=0.5)


def very_short() -> list[Point]:
    """Hardly over the shortest that is taken."""
    return _record([(0, 0), (70, 10), (104, 25)], lambda d: 90 + 0.03 * d, spacing=5, seed=5)


def _hills() -> Line:
    return [(x, 220 * sin(x / 500)) for x in range(0, 5001, 25)]


def without_heights() -> list[Point]:
    """From a planner that leaves the height out."""
    return [(x, y, None) for x, y, _ in _record(_hills(), lambda _: 0.0, spacing=15, seed=6)]


def heights_in_parts() -> list[Point]:
    """The height comes and goes: none at the start, a long gap, zeros after
    the signal was lost, none at the end."""
    points = _record(_hills(), lambda d: 640 + 90 * sin(d / 900), spacing=15, seed=7, drift=1)
    total = len(points)
    result: list[Point] = []
    for i, (x, y, ele) in enumerate(points):
        share = i / total
        if share < 0.08 or 0.3 < share < 0.55 or share > 0.93:
            ele = None
        elif 0.7 < share < 0.72:
            ele = 0.0
        result.append((x, y, ele))
    return result


def with_stops() -> list[Point]:
    """Lights, a level crossing, a coffee: the recorder goes on, and the
    position wanders about the spot."""
    points = _record(_hills(), lambda d: 300 + 25 * sin(d / 700), spacing=8, seed=8, drift=1)
    random = Random(8)
    result: list[Point] = []
    for i, (x, y, ele) in enumerate(points):
        result.append((x, y, ele))
        # How many points were recorded standing, and how far off they are.
        count, reach = {90: (40, 2.5), 260: (15, 0.3), 400: (600, 7.0)}.get(i, (0, 0.0))
        east = north = 0.0
        for _ in range(count):
            east = 0.8 * east + random.uniform(-reach, reach) * 0.6
            north = 0.8 * north + random.uniform(-reach, reach) * 0.6
            result.append((x + east, y + north, ele + random.uniform(-1, 1)))
    return result


def shoreline() -> list[Point]:
    """Along bays and round headlands, always a few metres above the water."""
    line: Line = [
        (x + 260 * sin(x / 390), 420 * sin(x / 700) + 150 * sin(x / 210))
        for x in range(0, 9001, 15)
    ]
    return _record(
        line, lambda d: 9 + 7 * sin(d / 480) + 4 * sin(d / 170), spacing=10, seed=9, drift=1.5
    )


def sea_to_summit() -> list[Point]:
    """From the harbour to a pass far inland."""
    line: Line = [
        (0.35 * y + 500 * sin(y / 1900) + 90 * sin(y / 260), y) for y in range(0, 26_001, 20)
    ]

    def height(d: float) -> float:
        return 2 + (0.004 * d if d < 6000 else 24 + 0.052 * (d - 6000))

    return _record(line, height, spacing=12, seed=10, drift=1.5, height_noise=0.6)


def round_the_pole() -> list[Point]:
    """All longitudes within a few kilometres, where degrees are useless."""
    line = [(x - 1500, y - 1500) for x, y in _arc(0, 0, 900, 0, 2 * pi, 90)]
    return _record(line, lambda d: 20 + 12 * sin(d / 450), spacing=12, seed=11)


def over_the_date_line() -> list[Point]:
    line: Line = [(x, 300 * sin(x / 600)) for x in range(0, 6001, 20)]
    return _record(line, lambda d: 60 + 30 * sin(d / 800), spacing=15, seed=12)


# Latitude and longitude of the first point's neighbourhood. In the open sea, as
# for the shipped routes, except where the place is what matters.
_AT_SEA = (45.0, -35.0)
TRACKS: dict[str, tuple[Callable[[], list[Point]], tuple[float, float]]] = {
    "stacked-pass": (stacked_pass, _AT_SEA),
    "town": (town, _AT_SEA),
    "river": (river, _AT_SEA),
    "long-day": (long_day, _AT_SEA),
    "very-short": (very_short, _AT_SEA),
    "without-heights": (without_heights, _AT_SEA),
    "heights-in-parts": (heights_in_parts, _AT_SEA),
    "with-stops": (with_stops, _AT_SEA),
    "shoreline": (shoreline, _AT_SEA),
    "sea-to-summit": (sea_to_summit, _AT_SEA),
    "round-the-pole": (round_the_pole, (89.98, 30.0)),
    "over-the-date-line": (over_the_date_line, (-16.8, 179.97)),
}


def track(name: str) -> list[TrackPoint]:
    draw, origin = TRACKS[name]
    return [TrackPoint(*unproject(x, y, origin), ele) for x, y, ele in draw()]


def gpx(name: str) -> str:
    points = "\n".join(
        f'<trkpt lat="{p.lat_deg:.7f}" lon="{p.lon_deg:.7f}">'
        + (f"<ele>{p.elevation_m:.1f}</ele>" if p.elevation_m is not None else "")
        + "</trkpt>"
        for p in track(name)
    )
    title = name.replace("-", " ").capitalize()
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<gpx version="1.1" creator="FreeWheel" xmlns="http://www.topografix.com/GPX/1/1">\n'
        f"<trk><name>{title}</name><trkseg>\n{points}\n</trkseg></trk>\n</gpx>\n"
    )


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name in TRACKS:
        (folder / f"{name}.gpx").write_text(gpx(name), encoding="utf-8")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
