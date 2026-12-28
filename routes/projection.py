"""Latitude / longitude to a local metric frame: x east, y north, in metres.

This is a tangent plane on the WGS84 ellipsoid touching the ground at the
origin. Points are converted to earth-centred coordinates and then expressed
along the origin's east and north axes. That is a few lines longer than the
usual "scale longitude by cos(latitude)" shortcut, but the shortcut's scale
drifts as you ride north or south (about 0.3 % per 20 km at 47 degrees),
while a tangent plane only suffers from the earth curving away underneath it.

Error to expect: lengths shrink by at most r^2 / 2R^2, where r is the distance
from the start and R the earth's radius. That is 0.0005 % at 20 km and 0.01 %
at 100 km, far below GPS noise. The frame is meant for bike rides, not for
crossing continents.
"""

from __future__ import annotations

from collections.abc import Iterable
from math import atan2, cos, degrees, hypot, radians, sin, sqrt

# WGS84, the datum GPX uses.
_A = 6378137.0  # equatorial radius, m
_E2 = 6.69437999014e-3  # first eccentricity squared


def project(
    lat_lon_deg: Iterable[tuple[float, float]], origin: tuple[float, float]
) -> list[tuple[float, float]]:
    """(lat, lon) pairs in degrees -> (x_m, y_m) relative to `origin`."""
    lat0, lon0 = radians(origin[0]), radians(origin[1])
    x0, y0, z0 = _earth_centred(lat0, lon0)

    result = []
    for lat, lon in lat_lon_deg:
        x, y, z = _earth_centred(radians(lat), radians(lon))
        dx, dy, dz = x - x0, y - y0, z - z0
        east = -sin(lon0) * dx + cos(lon0) * dy
        north = -sin(lat0) * (cos(lon0) * dx + sin(lon0) * dy) + cos(lat0) * dz
        result.append((east, north))
    return result


def unproject(x_m: float, y_m: float, origin: tuple[float, float]) -> tuple[float, float]:
    """The inverse of `project` for one point: (lat, lon) in degrees.

    Drops the point from the tangent plane onto the ellipsoid along the
    origin's vertical, the direction `project` flattened away. That is one
    quadratic; of its two roots we want the one next to the plane, the other
    is on the far side of the earth.
    """
    lat0, lon0 = radians(origin[0]), radians(origin[1])
    x, y, z = _earth_centred(lat0, lon0)
    x += -sin(lon0) * x_m - sin(lat0) * cos(lon0) * y_m
    y += cos(lon0) * x_m - sin(lat0) * sin(lon0) * y_m
    z += cos(lat0) * y_m
    up_x, up_y, up_z = cos(lat0) * cos(lon0), cos(lat0) * sin(lon0), sin(lat0)

    # On the ellipsoid, x² + y² + z² / (1 - e²) = a².
    a = up_x**2 + up_y**2 + up_z**2 / (1 - _E2)
    b = up_x * x + up_y * y + up_z * z / (1 - _E2)
    c = x**2 + y**2 + z**2 / (1 - _E2) - _A**2
    up = -c / (b + sqrt(b * b - a * c))
    x, y, z = x + up * up_x, y + up * up_y, z + up * up_z
    return degrees(atan2(z, (1 - _E2) * hypot(x, y))), degrees(atan2(y, x))


def _earth_centred(lat: float, lon: float) -> tuple[float, float, float]:
    """Point on the ellipsoid's surface. Elevation is left out on purpose, so
    that x and y don't depend on noisy elevation data."""
    n = _A / sqrt(1 - _E2 * sin(lat) ** 2)
    return n * cos(lat) * cos(lon), n * cos(lat) * sin(lon), n * (1 - _E2) * sin(lat)
