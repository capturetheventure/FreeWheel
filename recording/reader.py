"""Read a ride back out of a FIT file: its totals, or its way second by second.

Not a general FIT parser: it walks over the messages and decodes only those it
is asked for. For the totals that is the session, which carries what `fit.py`
put there. That is enough to list past rides, and copes with files from other
programs somebody may have dropped into the folder.

The way takes the records and the breaks between them. FIT only knows the time
of day, in whole seconds, but a ride goes by riding time. See `_riding_times`.
"""

from __future__ import annotations

import struct
from collections.abc import Iterator
from dataclasses import dataclass
from itertools import pairwise
from typing import NamedTuple

from recording.fit import _EPOCH_S

_SESSION, _RECORD, _EVENT = 18, 20, 21

_Fields = dict[int, tuple[str, float]]

# Field number in the session message: (name, scale).
_SESSION_FIELDS: _Fields = {
    2: ("start_time", 1),
    8: ("total_timer_time", 1000),
    9: ("total_distance", 100),
    16: ("avg_heart_rate", 1),
    18: ("avg_cadence", 1),
    20: ("avg_power", 1),
    21: ("max_power", 1),
    22: ("total_ascent", 1),
    48: ("total_work", 1),
}
_RECORD_FIELDS: _Fields = {
    253: ("timestamp", 1),
    4: ("cadence", 1),
    5: ("distance", 100),
    6: ("speed", 1000),
    7: ("power", 1),
}
_EVENT_FIELDS: _Fields = {0: ("event", 1), 1: ("event_type", 1)}
_TIMER, _START = 0, 0
# Width in bytes: (struct code, value that means "not available").
_UNSIGNED = {1: ("B", 0xFF), 2: ("H", 0xFFFF), 4: ("I", 0xFFFFFFFF)}


class NotARideError(ValueError):
    """The file isn't a FIT activity we can read."""


@dataclass(frozen=True)
class SavedTotals:
    """What the file says about the whole ride, rounded as FIT rounds it."""

    started_at_s: int  # Unix time
    duration_s: float
    distance_m: float
    avg_power_w: float
    max_power_w: float
    avg_hr_bpm: float | None
    avg_cadence_rpm: float | None
    energy_kj: float
    elevation_gain_m: float | None


def read_totals(data: bytes) -> SavedTotals:
    """Raises `NotARideError`."""
    try:
        session = _find_session(data)
    except (IndexError, KeyError, struct.error) as e:
        raise NotARideError("damaged FIT file") from e
    if session.get("start_time") is None or session.get("total_timer_time") is None:
        raise NotARideError("no session in this FIT file")
    duration = session["total_timer_time"]
    power = session.get("avg_power") or 0.0
    work = session.get("total_work")
    return SavedTotals(
        started_at_s=int(session["start_time"]) + _EPOCH_S,
        duration_s=duration,
        distance_m=session.get("total_distance") or 0.0,
        avg_power_w=power,
        max_power_w=session.get("max_power") or 0.0,
        avg_hr_bpm=session.get("avg_heart_rate"),
        avg_cadence_rpm=session.get("avg_cadence"),
        energy_kj=(power * duration if work is None else work) / 1000,
        elevation_gain_m=session.get("total_ascent"),
    )


def _find_session(data: bytes) -> dict[str, float | None]:
    for number, at, order, fields in _messages(data):
        if number == _SESSION:
            return _decode(data, at, order, fields, _SESSION_FIELDS)
    return {}


def _messages(data: bytes) -> Iterator[tuple[int, int, str, list[tuple[int, int]]]]:
    """Kind, place, byte order and fields of each message."""
    if data[8:12] != b".FIT":
        raise NotARideError("not a FIT file")
    at = data[0]
    end = at + struct.unpack_from("<I", data, 4)[0]
    # Local message number: (kind, byte order, fields, total size).
    layouts: dict[int, tuple[int, str, list[tuple[int, int]], int]] = {}
    while at < end:
        header = data[at]
        at += 1
        if header & 0x80:  # compressed timestamp
            local = header >> 5 & 0x03
        elif header & 0x40:
            order = ">" if data[at + 1] else "<"
            number = struct.unpack_from(order + "H", data, at + 2)[0]
            count = data[at + 4]
            at += 5
            fields = [(data[at + 3 * i], data[at + 3 * i + 1]) for i in range(count)]
            at += 3 * count
            size = sum(width for _, width in fields)
            if header & 0x20:  # developer fields: skipped, but they take room
                size += sum(data[at + 1 + 3 * i + 1] for i in range(data[at]))
                at += 1 + 3 * data[at]
            layouts[header & 0x0F] = (number, order, fields, size)
            continue
        else:
            local = header & 0x0F
        number, order, fields, size = layouts[local]
        yield number, at, order, fields
        at += size


def _decode(
    data: bytes, at: int, order: str, fields: list[tuple[int, int]], wanted: _Fields
) -> dict[str, float | None]:
    values: dict[str, float | None] = {}
    for number, width in fields:
        if number in wanted and width in _UNSIGNED:
            name, scale = wanted[number]
            code, invalid = _UNSIGNED[width]
            raw = struct.unpack_from(order + code, data, at)[0]
            values[name] = None if raw == invalid else raw / scale
        at += width
    return values


# ---------------------------------------------------------------------------
# Second by second
# ---------------------------------------------------------------------------

# Longer than anybody rides in one go. A file whose clock jumps by years must not
# fill the memory.
MAX_TRACK_S = 24 * 3600
# Slower than this, distance says nothing about time.
_MOVING_MPS = 1.0


@dataclass(frozen=True)
class Track:
    """One value for every whole second of riding time, from 0 on. Pauses don't
    show, and what was left of the last second is left out."""

    distance_m: list[float]  # never falls
    cadence_rpm: list[float]
    power_w: list[float]


class _Point(NamedTuple):
    timestamp_s: float
    distance_m: float
    speed_mps: float | None
    cadence_rpm: float
    power_w: float
    after_break: bool


def read_track(data: bytes) -> Track:
    """Raises `NotARideError`."""
    points: list[_Point] = []
    total_s: float | None = None
    broken = False
    try:
        for number, at, order, fields in _messages(data):
            if number == _RECORD:
                values = _decode(data, at, order, fields, _RECORD_FIELDS)
                when, far = values.get("timestamp"), values.get("distance")
                if when is None or far is None:
                    continue
                if points and when <= points[-1].timestamp_s:
                    continue
                points.append(
                    _Point(
                        when,
                        max(far, points[-1].distance_m) if points else far,
                        values.get("speed"),
                        values.get("cadence") or 0.0,
                        values.get("power") or 0.0,
                        broken,
                    )
                )
                broken = False
            elif number == _EVENT:
                event = _decode(data, at, order, fields, _EVENT_FIELDS)
                if event.get("event") == _TIMER and event.get("event_type") != _START:
                    broken = True
            elif number == _SESSION and total_s is None:
                session = _decode(data, at, order, fields, _SESSION_FIELDS)
                total_s = session.get("total_timer_time")
    except (IndexError, KeyError, struct.error) as e:
        raise NotARideError("damaged FIT file") from e
    if len(points) < 2:
        raise NotARideError("nothing was recorded in this FIT file")
    return _every_second(points, _riding_times(points, total_s))


def _riding_times(points: list[_Point], total_s: float | None) -> list[float]:
    """When each point was, in riding time.

    Samples are a second of riding apart and so are their timestamps, except in
    three places: the last one before a break and the first one after it are
    less than a second from their neighbours, as is the end of the ride, and a
    timestamp now and then skips a second because of when the clock was read. There
    the way that was covered tells the time better. Whatever is missing then from
    the riding time in the session is spread over these places."""
    steps: list[float] = []
    loose: list[int] = []
    for i, (before, after) in enumerate(pairwise(points)):
        apart = after.timestamp_s - before.timestamp_s
        # The last one before a break may have taken the place of the one just before it.
        closing = i + 2 == len(points) or points[i + 2].after_break
        if apart == 1 and not after.after_break and not closing:
            steps.append(1.0)
            continue
        loose.append(i)
        at_most = 1.0 if after.after_break else apart + closing
        speeds = [v for v in (before.speed_mps, after.speed_mps) if v is not None]
        speed = sum(speeds) / len(speeds) if speeds else 0.0
        if speed >= _MOVING_MPS:
            steps.append(min((after.distance_m - before.distance_m) / speed, at_most))
        else:
            steps.append(1.0 if after.after_break else apart)
    if total_s is not None and loose:
        missing = (total_s - sum(steps)) / len(loose)
        if abs(missing) <= 1:  # more is no rounding: a file that contradicts itself
            for i in loose:
                steps[i] = max(steps[i] + missing, 0.0)
    times = [0.0]
    for step in steps:
        times.append(times[-1] + step)
    return times


def _every_second(points: list[_Point], times: list[float]) -> Track:
    track = Track([], [], [])
    i = 0
    # A hair more, so that 59.999999 is a whole minute.
    for second in range(int(min(times[-1] + 1e-6, MAX_TRACK_S)) + 1):
        while i + 2 < len(times) and times[i + 1] <= second:
            i += 1
        before, after = points[i], points[i + 1]
        span = times[i + 1] - times[i]
        share = min((second - times[i]) / span, 1.0) if span > 0 else 1.0
        distance = before.distance_m + share * (after.distance_m - before.distance_m)
        nearest = after if share >= 0.5 else before
        track.distance_m.append(distance)
        track.cadence_rpm.append(nearest.cadence_rpm)
        track.power_w.append(nearest.power_w)
    return track
