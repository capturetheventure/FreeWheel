"""Read the totals back out of a FIT file.

Not a general FIT parser: it walks over the messages without decoding them and
stops to look at only one, the session, which carries the totals `fit.py` put
there. That is enough to list past rides, and copes with files from other
programs somebody may have dropped into the folder.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass

from recording.fit import _EPOCH_S

_SESSION = 18

# Field number in the session message: (name, scale).
_FIELDS = {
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
    if data[8:12] != b".FIT":
        raise NotARideError("not a FIT file")
    at = data[0]
    end = at + struct.unpack_from("<I", data, 4)[0]
    # Local message number: (is it a session, byte order, fields, total size).
    layouts: dict[int, tuple[bool, str, list[tuple[int, int]], int]] = {}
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
            layouts[header & 0x0F] = (number == _SESSION, order, fields, size)
            continue
        else:
            local = header & 0x0F
        is_session, order, fields, size = layouts[local]
        if is_session:
            return _decode(data, at, order, fields)
        at += size
    return {}


def _decode(
    data: bytes, at: int, order: str, fields: list[tuple[int, int]]
) -> dict[str, float | None]:
    values: dict[str, float | None] = {}
    for number, width in fields:
        if number in _FIELDS and width in _UNSIGNED:
            name, scale = _FIELDS[number]
            code, invalid = _UNSIGNED[width]
            raw = struct.unpack_from(order + code, data, at)[0]
            values[name] = None if raw == invalid else raw / scale
        at += width
    return values
