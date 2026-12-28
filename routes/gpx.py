"""GPX parsing: file contents in, raw track points out. No cleaning here.

Standard library only: we need three numbers per point from a flat XML file,
which doesn't justify a dependency.

Tags are matched by local name because the namespace differs between GPX 1.0
and 1.1, and some exporters leave it out.

The file may come from anywhere, so it gets no chance to be expensive: a GPX
file never needs a document type declaration, and that is where XML keeps its
tricks (entities that expand to gigabytes, or that name other files).
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Literal, get_args

# What the land beside the road looks like. A file can ask for one, see `_biome`.
Biome = Literal["countryside", "alpine", "outback", "coast"]

RouteProblem = Literal["not_gpx", "no_track", "too_short", "too_long"]

# The parser gets the file in pieces of this size. One call for a large file
# would keep Python's other threads waiting until it is done.
_PIECE = 64 * 1024

# From below the Dead Sea to above Everest. Anything else is a broken value.
_ELEVATIONS_M = (-1_000.0, 10_000.0)


class RouteError(ValueError):
    """The file can't be turned into a rideable route."""

    def __init__(self, message: str, problem: RouteProblem = "not_gpx") -> None:
        super().__init__(message)
        self.problem = problem


@dataclass(frozen=True)
class TrackPoint:
    lat_deg: float
    lon_deg: float
    elevation_m: float | None = None


@dataclass(frozen=True)
class GpxTrack:
    name: str | None
    points: list[TrackPoint]
    description: str | None = None
    biome: Biome | None = None


def parse(data: str | bytes) -> GpxTrack:
    """Read the first track of a GPX document, or its first planned route
    (`<rte>`) if it has no track. Raises `RouteError`.

    The segments of a track are joined: recorders start a new one after a
    pause or a lost signal, not because the road ends. Further tracks are
    ignored, since they are usually separate rides.
    """
    root = _read_xml(data)
    if _local(root) != "gpx":
        raise RouteError(f"not a GPX file (root element is <{_local(root)}>)")

    for container, point_tag in (("trk", "trkpt"), ("rte", "rtept")):
        for element in root.iter():
            if _local(element) != container:
                continue
            points = [_point(e) for e in element.iter() if _local(e) == point_tag]
            if points:
                return GpxTrack(
                    name=_name(element) or _document_name(root),
                    points=points,
                    description=_text(element, "desc"),
                    biome=_biome(element),
                )
    raise RouteError("no track or route points in the file", "no_track")


class _Builder(ET.TreeBuilder):
    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise RouteError("not a GPX file (it has a document type declaration)")


def _read_xml(data: str | bytes) -> ET.Element:
    parser = ET.XMLParser(target=_Builder())
    try:
        for start in range(0, len(data), _PIECE):
            parser.feed(data[start : start + _PIECE])
        return parser.close()
    except (ET.ParseError, LookupError, ValueError) as e:
        # Beside bad XML: an encoding Python doesn't know or can't use here.
        if isinstance(e, RouteError):
            raise
        raise RouteError(f"not valid XML: {e}") from e


def _point(element: ET.Element) -> TrackPoint:
    try:
        lat, lon = float(element.attrib["lat"]), float(element.attrib["lon"])
    except (KeyError, ValueError) as e:
        raise RouteError(f"point without a usable lat/lon: {element.attrib}") from e
    # Written so that NaN fails too.
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise RouteError(f"point outside the globe: lat={lat}, lon={lon}")
    return TrackPoint(lat, lon, _elevation(_child_text(element, "ele")))


def _elevation(text: str | None) -> float | None:
    """A broken elevation is treated as a missing one: unlike a broken
    position, it can be filled in from the neighbours."""
    try:
        value = float(text or "")
    except ValueError:
        return None
    # NaN fails this too.
    return value if _ELEVATIONS_M[0] <= value <= _ELEVATIONS_M[1] else None


def _document_name(root: ET.Element) -> str | None:
    # GPX 1.1 puts it in <metadata>, 1.0 directly under <gpx>.
    for child in root:
        if _local(child) == "metadata":
            return _name(child)
    return _name(root)


def _biome(track: ET.Element) -> Biome | None:
    """From `<extensions><biome>` in the track, FreeWheel's own addition to GPX."""
    for child in track:
        if _local(child) == "extensions":
            named = _text(child, "biome")
            return next((biome for biome in get_args(Biome) if biome == named), None)
    return None


def _name(element: ET.Element) -> str | None:
    return _text(element, "name")


def _text(element: ET.Element, tag: str) -> str | None:
    """On one line, whatever the file does with spaces and line breaks."""
    return " ".join((_child_text(element, tag) or "").split()) or None


def _child_text(element: ET.Element, tag: str) -> str | None:
    for child in element:
        if _local(child) == tag:
            return child.text
    return None


def _local(element: ET.Element) -> str:
    return element.tag.rpartition("}")[2]
