"""A road's fingerprint: enough of its shape to know it again.

A ride remembers the road it was ridden on, because a route's id says little: a file can be
replaced under the same name, or added again under another. The fingerprint is a line of
text to be kept with the ride. It isn't a checksum. A later version of `route.py` may put
the same road a metre beside where it is today, and times ridden on it must stay valid.
"""

from __future__ import annotations

from functools import lru_cache
from math import hypot
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from routes.route import Route

_POINTS = 24

# How far off a point may be, and by how much more or less there may be to ride.
_SIDEWAYS_M = 20.0
_HEIGHT_M = 10.0
_LENGTH_M = 20.0


def fingerprint(route: Route) -> str:
    """`loop 5099: 0 0 120, 203 -41 122, ...`: the length, then x, y and height of points at
    even distances, in metres from the start."""
    total = route.total_distance_m
    at = [route.at(total * i / _POINTS) for i in range(_POINTS)]
    points = ", ".join(f"{p.x_m:.0f} {p.y_m:.0f} {p.elevation_m:.0f}" for p in at)
    return f"{'loop' if route.is_loop else 'line'} {total:.0f}: {points}"


def same_road(a: str, b: str) -> bool:
    """False too if one of them can't be understood."""
    if a == b:
        return True
    one, other = _read(a), _read(b)
    if one is None or other is None or len(one[2]) != len(other[2]):
        return False
    return (
        one[0] == other[0]
        and abs(one[1] - other[1]) <= _LENGTH_M
        and all(
            hypot(p[0] - q[0], p[1] - q[1]) <= _SIDEWAYS_M and abs(p[2] - q[2]) <= _HEIGHT_M
            for p, q in zip(one[2], other[2], strict=True)
        )
    )


def road_length_m(road: str) -> float | None:
    """From its fingerprint. None if that can't be understood."""
    read = _read(road)
    return read and read[1]


@lru_cache(maxsize=1024)
def _read(text: str) -> tuple[str, float, list[tuple[float, float, float]]] | None:
    try:
        head, points = text.split(":")
        kind, length = head.split()
        return kind, float(length), [tuple(map(float, p.split())) for p in points.split(",")]
    except ValueError:
        return None
