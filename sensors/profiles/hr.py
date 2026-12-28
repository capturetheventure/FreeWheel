"""Heart Rate Measurement (characteristic 0x2A37, service 0x180D).

Spec: Bluetooth GATT Specification Supplement, section 3.114 (Heart Rate
Measurement). The flags byte (byte 0) is little-endian and dictates which
optional fields follow. Field order in the payload is fixed by the spec:

    [flags:1] [hr:1 or 2] [energy_expended:2]? [rr_interval:2]*

Flags byte bit assignments:
    bit 0 — Heart Rate Value Format:  0 = uint8, 1 = uint16
    bit 1 — Sensor Contact Detected:  meaningful only if bit 2 is set
    bit 2 — Sensor Contact Supported
    bit 3 — Energy Expended Present:  uint16 LE, units of kJ
    bit 4 — RR-Interval Present:      0 or more uint16 LE values, units of 1/1024 s

RR intervals can be repeated until the payload is exhausted, so we read them
in a loop rather than assuming a single value.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from sensors.profiles._reader import PayloadReader

CHARACTERISTIC_UUID = "00002a37-0000-1000-8000-00805f9b34fb"
SERVICE_UUID = "0000180d-0000-1000-8000-00805f9b34fb"


@dataclass
class HeartRateReading:
    bpm: int
    # None means "sensor doesn't support contact detection". True/False are the
    # actual states. Distinguishing these matters: a chest strap that reports
    # contact=False is meaningfully different from one that doesn't track it.
    sensor_contact: bool | None = None
    energy_expended_kj: int | None = None
    rr_intervals_s: list[float] = field(default_factory=list)


def parse(data: bytes) -> HeartRateReading:
    if len(data) < 2:
        raise ValueError(f"HR payload too short: {len(data)} bytes")

    r = PayloadReader(data, "HR")
    flags = r.uint(1)
    hr_uint16 = bool(flags & 0x01)
    contact_detected = bool(flags & 0x02)
    contact_supported = bool(flags & 0x04)
    energy_present = bool(flags & 0x08)
    rr_present = bool(flags & 0x10)

    bpm = r.uint(2) if hr_uint16 else r.uint(1)

    contact: bool | None = contact_detected if contact_supported else None

    energy: int | None = r.uint(2) if energy_present else None

    rr: list[float] = []
    if rr_present:
        # Per spec: keep reading uint16 LE values until the payload is exhausted.
        while r.remaining >= 2:
            rr.append(r.uint(2) / 1024.0)

    return HeartRateReading(
        bpm=bpm,
        sensor_contact=contact,
        energy_expended_kj=energy,
        rr_intervals_s=rr,
    )
