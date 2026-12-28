"""Writes `demo-loop.gpx`, the route the bridge rides when given no other.

    uv run python routes/data/generate_demo.py

The course is made up: hand-placed corners joined by a smooth curve, plus a
list of slopes. It is anchored in the middle of the Atlantic so that nobody
mistakes it for a real road. Edit the two tables below and run it again to
change the course.
"""

from __future__ import annotations

from itertools import pairwise
from math import cos, dist, hypot, pi, radians
from pathlib import Path

OUTPUT = Path(__file__).parent / "demo-loop.gpx"
ORIGIN_LAT, ORIGIN_LON = 45.0, -30.0
POINT_SPACING_M = 10.0

# Corners in metres (x east, y north). The road passes through each of them
# and returns to the first.
CORNERS = [
    (0, 0),  # start: flat, heading east
    (350, 20),
    (650, 120),
    (820, 330),  # the climb begins, bending north
    (780, 560),
    (900, 700),  # three switchbacks
    (1080, 690),
    (1130, 760),
    (1060, 830),
    (850, 840),
    (790, 910),
    (860, 980),
    (1050, 990),
    (1100, 1070),
    (1020, 1150),
    (800, 1180),  # the summit plateau
    (520, 1260),
    (250, 1180),  # the descent, sweeping south
    (120, 980),
    (180, 780),
    (60, 610),
    (-150, 540),
    (-300, 380),  # rollers back to the start
    (-330, 180),
    (-200, 40),
]

# (share of the lap ridden, gradient in percent). Gradient changes smoothly
# from one entry to the next. The lap has to end at the height it started, so
# whatever is left over is spread evenly across it.
SLOPES = [
    (0.00, 0.0),
    (0.10, 0.5),
    (0.16, 3.0),
    (0.24, 6.0),
    (0.32, 5.0),
    (0.40, 9.0),
    (0.46, 6.5),
    (0.50, 1.0),
    (0.56, -0.5),
    (0.62, -5.0),
    (0.70, -9.5),
    (0.76, -7.5),
    (0.81, -8.5),
    (0.85, -1.0),
    (0.88, 4.0),
    (0.91, -3.0),
    (0.95, -2.0),
    (1.00, 0.0),
]
START_ELEVATION_M = 40.0


def _curve() -> list[tuple[float, float]]:
    """Closed Catmull-Rom spline, sampled finely."""
    n = len(CORNERS)
    result = []
    for i in range(n):
        p0, p1, p2, p3 = (CORNERS[(i + k) % n] for k in (-1, 0, 1, 2))
        for s in range(200):
            t = s / 200
            result.append(
                tuple(
                    0.5
                    * (
                        2 * b
                        + (c - a) * t
                        + (2 * a - 5 * b + 4 * c - d) * t**2
                        + (3 * b - a - 3 * c + d) * t**3
                    )
                    for a, b, c, d in zip(p0, p1, p2, p3, strict=True)
                )
            )
    result.append(result[0])
    return result


def _slope(share: float) -> float:
    for (s0, g0), (s1, g1) in pairwise(SLOPES):
        if share <= s1:
            t = (share - s0) / (s1 - s0)
            return g0 + (g1 - g0) * (1 - cos(pi * t)) / 2
    return SLOPES[-1][1]


def gpx() -> str:
    fine = _curve()
    points, since_last = [fine[0]], 0.0
    for a, b in pairwise(fine):
        step = dist(a, b)
        since_last += step
        if since_last >= POINT_SPACING_M:
            points.append(b)
            since_last = 0.0
    points[-1 if dist(points[-1], fine[0]) < POINT_SPACING_M / 2 else len(points) :] = [fine[0]]

    distance = [0.0]
    for a, b in pairwise(points):
        distance.append(distance[-1] + hypot(b[0] - a[0], b[1] - a[1]))
    shares = [d / distance[-1] for d in distance]
    elevation = [0.0]
    for i in range(1, len(points)):
        slope = _slope((shares[i] + shares[i - 1]) / 2)
        elevation.append(elevation[-1] + slope / 100 * (distance[i] - distance[i - 1]))

    # Good to a few centimetres over a kilometre; the loader measures the
    # actual distances anyway.
    m_per_deg_lat = 111_132.0
    m_per_deg_lon = 111_412.8 * cos(radians(ORIGIN_LAT)) - 93.5 * cos(3 * radians(ORIGIN_LAT))
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="FreeWheel" xmlns="http://www.topografix.com/GPX/1/1">',
        "  <metadata><desc>Fictional course made by generate_demo.py</desc></metadata>",
        "  <trk>",
        "    <name>FreeWheel Demo Loop</name>",
        "    <desc>A bit of everything in 5 km: a climb with switchbacks and a fast way down.</desc>",
        "    <trkseg>",
    ]
    for (x, y), ele, share in zip(points, elevation, shares, strict=True):
        lat = ORIGIN_LAT + y / m_per_deg_lat
        lon = ORIGIN_LON + x / m_per_deg_lon
        ele += START_ELEVATION_M - elevation[-1] * share
        lines.append(f'      <trkpt lat="{lat:.6f}" lon="{lon:.6f}"><ele>{ele:.2f}</ele></trkpt>')
    lines += ["    </trkseg>", "  </trk>", "</gpx>", ""]
    return "\n".join(lines)


def main() -> None:
    OUTPUT.write_text(gpx(), encoding="utf-8")


if __name__ == "__main__":
    main()
