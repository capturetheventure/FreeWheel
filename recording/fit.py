"""Encode a ride as a FIT activity file.

FIT is Garmin's binary format, and the one Strava, Garmin Connect and
intervals.icu all import. The alternative, TCX, is easier to write but has no
way to say "indoor" or "virtual", which decides how those services treat
speed and distance.

A file is a header, a series of messages and a checksum. Every message type is
announced by a definition (which fields, how wide) and followed by any number
of data messages in that layout. The tables below hold the definitions we
need; the numbers come from the FIT SDK's `Profile.xlsx`.
"""

from __future__ import annotations

import struct
from collections.abc import Sequence
from dataclasses import replace
from datetime import datetime
from itertools import groupby, pairwise

from recording.ride import Sample, is_break, summarize

# FIT time starts at 1989-12-31T00:00:00Z.
_EPOCH_S = 631_065_600

# FIT base types: (type id, struct code, value that means "not available").
_ENUM = (0x00, "B", 0xFF)
_UINT8 = (0x02, "B", 0xFF)
_UINT16 = (0x84, "H", 0xFFFF)
_SINT32 = (0x85, "i", 0x7FFFFFFF)
_UINT32 = (0x86, "I", 0xFFFFFFFF)

_PROTOCOL_VERSION = 0x10  # 1.0: we use nothing newer
_PROFILE_VERSION = 2100

# Enum values from the profile.
_FILE_ACTIVITY = 4
_MANUFACTURER_DEVELOPMENT = 255  # for software without a Garmin-issued id
_SPORT_CYCLING = 2
_SUB_SPORT_INDOOR_CYCLING = 6
_SUB_SPORT_VIRTUAL_ACTIVITY = 58
_EVENT_TIMER, _EVENT_SESSION, _EVENT_LAP, _EVENT_ACTIVITY = 0, 8, 9, 26
_START, _STOP, _STOP_ALL = 0, 1, 4


class _Message:
    """One message type: its global number and its fields, each given as
    name=(field number, base type, scale, offset)."""

    def __init__(self, local: int, number: int, **fields: tuple) -> None:
        self._local = local
        self._fields = {name: (*f, 1, 0)[:4] for name, f in fields.items()}
        self._struct = struct.Struct("<B" + "".join(f[1][1] for f in self._fields.values()))
        self.definition = struct.pack("<BBBHB", 0x40 | local, 0, 0, number, len(fields)) + b"".join(
            bytes((field, struct.calcsize(code), type_id))
            for field, (type_id, code, _), _, _ in self._fields.values()
        )

    def data(self, **values: float | None) -> bytes:
        raw = [
            _to_raw(values.pop(name), *field[1:]) if name in values else field[1][2]
            for name, field in self._fields.items()
        ]
        if values:
            raise TypeError(f"not in this message: {sorted(values)}")
        return self._struct.pack(self._local, *raw)


def _to_raw(value: float | None, base_type: tuple, scale: float, offset: float) -> int:
    _, code, invalid = base_type
    if value is None:
        return invalid
    # A value that doesn't fit is limited to the nearest one that does: one
    # absurd sensor reading must not cost the rider the whole file.
    low = -invalid if code.islower() else 0
    return min(max(round((value + offset) * scale), low), invalid - 1)


_TIMESTAMP = (253, _UINT32, 1, -_EPOCH_S)

_FILE_ID = _Message(
    0,
    0,
    type=(0, _ENUM),
    manufacturer=(1, _UINT16),
    product=(2, _UINT16),
    time_created=(4, _UINT32, 1, -_EPOCH_S),
)
_EVENT = _Message(1, 21, timestamp=_TIMESTAMP, event=(0, _ENUM), event_type=(1, _ENUM))
_RECORD = _Message(
    2,
    20,
    timestamp=_TIMESTAMP,
    position_lat=(0, _SINT32, 2**31 / 180, 0),
    position_long=(1, _SINT32, 2**31 / 180, 0),
    altitude=(2, _UINT16, 5, 500),
    heart_rate=(3, _UINT8),
    cadence=(4, _UINT8),
    distance=(5, _UINT32, 100, 0),
    speed=(6, _UINT16, 1000, 0),
    power=(7, _UINT16),
)
_LAP = _Message(
    3,
    19,
    message_index=(254, _UINT16),
    timestamp=_TIMESTAMP,
    event=(0, _ENUM),
    event_type=(1, _ENUM),
    start_time=(2, _UINT32, 1, -_EPOCH_S),
    total_elapsed_time=(7, _UINT32, 1000, 0),
    total_timer_time=(8, _UINT32, 1000, 0),
    total_distance=(9, _UINT32, 100, 0),
    avg_speed=(13, _UINT16, 1000, 0),
    max_speed=(14, _UINT16, 1000, 0),
    avg_heart_rate=(15, _UINT8),
    max_heart_rate=(16, _UINT8),
    avg_cadence=(17, _UINT8),
    max_cadence=(18, _UINT8),
    avg_power=(19, _UINT16),
    max_power=(20, _UINT16),
    total_ascent=(21, _UINT16),
    sport=(25, _ENUM),
    sub_sport=(39, _ENUM),
    total_work=(41, _UINT32),
)
_SESSION = _Message(
    4,
    18,
    message_index=(254, _UINT16),
    timestamp=_TIMESTAMP,
    event=(0, _ENUM),
    event_type=(1, _ENUM),
    start_time=(2, _UINT32, 1, -_EPOCH_S),
    sport=(5, _ENUM),
    sub_sport=(6, _ENUM),
    total_elapsed_time=(7, _UINT32, 1000, 0),
    total_timer_time=(8, _UINT32, 1000, 0),
    total_distance=(9, _UINT32, 100, 0),
    avg_speed=(14, _UINT16, 1000, 0),
    max_speed=(15, _UINT16, 1000, 0),
    avg_heart_rate=(16, _UINT8),
    max_heart_rate=(17, _UINT8),
    avg_cadence=(18, _UINT8),
    max_cadence=(19, _UINT8),
    avg_power=(20, _UINT16),
    max_power=(21, _UINT16),
    total_ascent=(22, _UINT16),
    first_lap_index=(25, _UINT16),
    num_laps=(26, _UINT16),
    trigger=(28, _ENUM),
    total_work=(48, _UINT32),
)
_ACTIVITY = _Message(
    5,
    34,
    timestamp=_TIMESTAMP,
    total_timer_time=(0, _UINT32, 1000, 0),
    num_sessions=(1, _UINT16),
    type=(2, _ENUM),
    event=(3, _ENUM),
    event_type=(4, _ENUM),
    local_timestamp=(5, _UINT32, 1, -_EPOCH_S),
)


def encode(samples: Sequence[Sample]) -> bytes:
    """The bytes of a FIT file with one session, of as many laps as the samples
    have. Needs at least one sample."""
    start, end = samples[0].timestamp_s, samples[-1].timestamp_s
    body = [
        *(m.definition for m in (_FILE_ID, _EVENT, _RECORD, _LAP, _SESSION, _ACTIVITY)),
        _FILE_ID.data(
            type=_FILE_ACTIVITY,
            manufacturer=_MANUFACTURER_DEVELOPMENT,
            product=0,
            time_created=start,
        ),
        _EVENT.data(timestamp=start, event=_EVENT_TIMER, event_type=_START),
        _record(samples[0]),
    ]
    for before, sample in pairwise(samples):
        if is_break(before, sample):
            for t, what in ((before.timestamp_s, _STOP_ALL), (sample.timestamp_s, _START)):
                body.append(_EVENT.data(timestamp=t, event=_EVENT_TIMER, event_type=what))
        body.append(_record(sample))
    body.append(_EVENT.data(timestamp=end, event=_EVENT_TIMER, event_type=_STOP_ALL))

    laps = _laps(samples)
    totals = _totals(samples)
    body += [
        *(
            _LAP.data(event=_EVENT_LAP, message_index=i, **_totals(lap))
            for i, lap in enumerate(laps)
        ),
        _SESSION.data(
            event=_EVENT_SESSION,
            message_index=0,
            first_lap_index=0,
            num_laps=len(laps),
            trigger=0,
            **totals,
        ),
        _ACTIVITY.data(
            timestamp=end,
            total_timer_time=totals["total_timer_time"],
            num_sessions=1,
            type=0,
            event=_EVENT_ACTIVITY,
            event_type=_STOP,
            local_timestamp=end + _utc_offset_s(end),
        ),
    ]

    messages = b"".join(body)
    header = struct.pack("<BBHI4s", 14, _PROTOCOL_VERSION, _PROFILE_VERSION, len(messages), b".FIT")
    header += struct.pack("<H", _crc(header))
    return header + messages + struct.pack("<H", _crc(header + messages))


def _laps(samples: Sequence[Sample]) -> list[list[Sample]]:
    """Each lap begins where the one before it ended, with a copy of that sample:
    the second up to a lap's first sample was ridden in that lap."""
    laps: list[list[Sample]] = []
    for _, group in groupby(samples, key=lambda s: s.lap):
        lap = list(group)
        if len(laps) == 1 and len(laps[0]) == 1:
            # Skipped within the first second, so there is nothing in it.
            lap.insert(0, laps.pop()[0])
        elif laps:
            # Only the place and the time count, not how hard it was there.
            end = laps[-1][-1]
            lap.insert(0, replace(end, power_w=0.0, cadence_rpm=0.0, speed_mps=0.0, hr_bpm=None))
        laps.append(lap)
    return laps


def _totals(samples: Sequence[Sample]) -> dict[str, float | None]:
    """What a lap and a session have in common."""
    total = summarize(samples)
    start, end = samples[0].timestamp_s, samples[-1].timestamp_s
    distance_m = total.distance_m - samples[0].distance_m
    return {
        "timestamp": end,
        "event_type": _STOP,
        "start_time": start,
        "sport": _SPORT_CYCLING,
        # "Virtual" means a ride through a (made-up or real) place.
        "sub_sport": _SUB_SPORT_INDOOR_CYCLING
        if samples[0].lat_deg is None
        else _SUB_SPORT_VIRTUAL_ACTIVITY,
        # Never below the riding time, which isn't rounded to seconds.
        "total_elapsed_time": max(end - start, total.duration_s),
        "total_timer_time": total.duration_s,
        "total_distance": distance_m,
        "avg_speed": distance_m / total.duration_s if total.duration_s > 0 else 0,
        "max_speed": max(s.speed_mps for s in samples),
        "avg_heart_rate": total.avg_hr_bpm,
        "max_heart_rate": total.max_hr_bpm,
        "avg_cadence": total.avg_cadence_rpm,
        "max_cadence": total.max_cadence_rpm,
        "avg_power": total.avg_power_w,
        "max_power": total.max_power_w,
        "total_ascent": total.elevation_gain_m,
        "total_work": total.energy_kj * 1000,
    }


def _record(s: Sample) -> bytes:
    return _RECORD.data(
        timestamp=s.timestamp_s,
        position_lat=s.lat_deg,
        position_long=s.lon_deg,
        altitude=s.elevation_m,
        heart_rate=s.hr_bpm,
        cadence=s.cadence_rpm,
        distance=s.distance_m,
        speed=s.speed_mps,
        power=s.power_w,
    )


def _utc_offset_s(timestamp_s: int) -> int:
    offset = datetime.fromtimestamp(timestamp_s).astimezone().utcoffset()
    return int(offset.total_seconds()) if offset else 0


def _crc_table() -> list[int]:
    table = []
    for value in range(256):
        for _ in range(8):
            value = (value >> 1) ^ (0xA001 if value & 1 else 0)
        table.append(value)
    return table


_CRC_TABLE = _crc_table()


def _crc(data: bytes) -> int:
    """CRC-16/ARC, the FIT checksum."""
    crc = 0
    for byte in data:
        crc = (crc >> 8) ^ _CRC_TABLE[(crc ^ byte) & 0xFF]
    return crc
