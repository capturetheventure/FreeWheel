"""Courses to ride: GPX in, an evenly spaced road with smooth gradients out.

    gpx.py         GPX file -> raw track points (latitude / longitude / elevation)
    projection.py  latitude / longitude -> local x (east) / y (north) in metres
    route.py       cleaning, smoothing, resampling, and lookups by distance
    climbs.py      where the climbs of a road are
    shape.py       a road's fingerprint, to know it again

No asyncio and no networking, same as `physics/`. The bridge asks a `Route`
where the rider is and how steep it is there; it doesn't need to know how the
route was made.
"""

from pathlib import Path

from routes.climbs import Climb
from routes.gpx import Biome, RouteError, RouteProblem
from routes.route import Route, RoutePoint, build_route, load_route
from routes.shape import road_length_m, same_road

_DATA = Path(__file__).parent / "data"

# Ships with the package so the bridge has somewhere to ride with no arguments.
# Made up by `routes/data/generate_demo.py`; not a real place.
DEMO_ROUTE_PATH = _DATA / "demo-loop.gpx"

# All that ship with FreeWheel, in the order to offer them: from easy to hard.
# The others are made by `routes/data/generate_standard.py`.
STANDARD_ROUTE_PATHS = (
    DEMO_ROUTE_PATH,
    _DATA / "polder-ring.gpx",
    _DATA / "saltbush-straight.gpx",
    _DATA / "heather-hills.gpx",
    _DATA / "cuttlebone-coast.gpx",
    _DATA / "ember-dome.gpx",
    _DATA / "lantern-head.gpx",
    _DATA / "three-walls.gpx",
    _DATA / "larch-pass.gpx",
    _DATA / "long-way-round.gpx",
)

__all__ = [
    "DEMO_ROUTE_PATH",
    "STANDARD_ROUTE_PATHS",
    "Biome",
    "Climb",
    "Route",
    "RouteError",
    "RoutePoint",
    "RouteProblem",
    "build_route",
    "load_route",
    "road_length_m",
    "same_road",
]
