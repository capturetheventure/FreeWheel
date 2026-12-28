"""Cycling Speed and Cadence Measurement (characteristic 0x2A5B, service 0x1816).

Spec: Bluetooth GATT Specification Supplement, section 3.65 (CSC
Measurement). Field order:

    [flags:1]
    [cumulative_wheel_revs:4 LE + last_wheel_event:2 LE]?   bit 0  (1/1024 s)
    [cumulative_crank_revs:2 LE + last_crank_event:2 LE]?   bit 1  (1/1024 s)

Note: CSC uses 1/1024 s for *both* event-time fields, unlike Cycling Power
which uses 1/2048 s for the wheel event. Easy to confuse — comments below
re-state it at each use site.

RPM is not transmitted directly. The trainer reports cumulative crank
revolutions and the time of the last crank event; you derive RPM from the
delta between two readings. Both fields are uint16 and wrap, so we mod-65536
the differences.

`parse()` is pure — it returns the raw spec fields. `CrankRpmTracker` is the
stateful helper that derives RPM across consecutive readings.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from sensors.profiles._reader import PayloadReader

CHARACTERISTIC_UUID = "00002a5b-0000-1000-8000-00805f9b34fb"
SERVICE_UUID = "00001816-0000-1000-8000-00805f9b34fb"


@dataclass
class CscReading:
    cumulative_wheel_revs: int | None = None
    last_wheel_event_s: float | None = None  # 1/1024 s resolution on the wire
    cumulative_crank_revs: int | None = None
    last_crank_event_s: float | None = None  # 1/1024 s resolution on the wire


def parse(data: bytes) -> CscReading:
    if len(data) < 1:
        raise ValueError("CSC payload empty")

    r = PayloadReader(data, "CSC")
    flags = r.uint(1)

    wheel_revs: int | None = None
    wheel_event: float | None = None
    if flags & 0x01:  # Wheel Revolution Data Present
        wheel_revs = r.uint(4)
        wheel_event = r.uint(2) / 1024.0

    crank_revs: int | None = None
    crank_event: float | None = None
    if flags & 0x02:  # Crank Revolution Data Present
        crank_revs = r.uint(2)
        crank_event = r.uint(2) / 1024.0

    return CscReading(
        cumulative_wheel_revs=wheel_revs,
        last_wheel_event_s=wheel_event,
        cumulative_crank_revs=crank_revs,
        last_crank_event_s=crank_event,
    )


# Both crank fields are uint16, so they wrap at this boundary.
_UINT16_MOD = 1 << 16
# Event time is in seconds (we already divided by 1024 in parse), so the
# wraparound period in seconds is 65536 / 1024 = 64.0.
_EVENT_TIME_PERIOD_S = _UINT16_MOD / 1024.0
# Anything above this is arithmetic garbage, not pedaling. Both deltas are
# taken modulo their wrap period, so a pause longer than 64 s (event time
# wraps more than once) or a sensor that restarts its rev counter produces a
# huge revs-per-second figure. Track sprinters peak around 250 RPM.
_MAX_PLAUSIBLE_RPM = 300.0
# After standing still for about this long the event time has wrapped, and the
# difference would be a plausible number that means nothing.
_BASELINE_LASTS_S = 60.0


class CrankData(Protocol):
    """In a CSC reading and, with the same units, in a Cycling Power one."""

    cumulative_crank_revs: int | None
    last_crank_event_s: float | None


class CrankRpmTracker:
    """Compute RPM from successive readings with crank data.

    Holds the previous (revs, event_time) pair and applies modular arithmetic
    on the deltas to handle uint16 wraparound. Returns None until it has two
    readings to compare, or when no new crank event has occurred since the
    last update (delta_time == 0 → would divide by zero), or when the deltas
    don't describe physically possible pedaling (see `_MAX_PLAUSIBLE_RPM`).

    One tracker per BLE connection: call `reset()` after a reconnect so the
    first reading of the new connection is a fresh baseline rather than being
    diffed against a reading from before the gap.
    """

    def __init__(self) -> None:
        self._prev_revs: int | None = None
        self._prev_event_s: float | None = None
        self._turned_at: float | None = None

    def reset(self) -> None:
        self._prev_revs = None
        self._prev_event_s = None

    def update(self, reading: CrankData, now_s: float | None = None) -> float | None:
        """`now_s` is any steady clock. With it, the first turn after a long stop is
        a new baseline."""
        if reading.cumulative_crank_revs is None or reading.last_crank_event_s is None:
            return None

        revs = reading.cumulative_crank_revs
        event_s = reading.last_crank_event_s

        if self._prev_revs is None or self._prev_event_s is None:
            self._prev_revs = revs
            self._prev_event_s = event_s
            self._turned_at = now_s
            return None

        delta_revs = (revs - self._prev_revs) % _UINT16_MOD
        delta_t = (event_s - self._prev_event_s) % _EVENT_TIME_PERIOD_S

        # Update state regardless — even a "no new event" reading is the
        # latest baseline for the next call.
        self._prev_revs = revs
        self._prev_event_s = event_s

        if delta_t == 0:
            # No new crank event since the last reading. Real cadence is
            # unknown (could be coasting, could be stationary).
            return None

        since, self._turned_at = self._turned_at, now_s
        if since is not None and now_s is not None and now_s - since > _BASELINE_LASTS_S:
            return None

        rpm = (delta_revs / delta_t) * 60.0
        if rpm > _MAX_PLAUSIBLE_RPM:
            return None
        return rpm
