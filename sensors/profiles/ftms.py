"""Indoor Bike Data (characteristic 0x2AD2, service 0x1826 — FTMS).

Spec: Bluetooth GATT Specification Supplement, section 3.185 (Indoor Bike
Data). This is the most error-prone parser in the project, so the layout is
spelled out exhaustively below — get this wrong and downstream physics gets
garbage.

Wire layout:

    [flags:2 LE]                           ALWAYS PRESENT
    [instantaneous_speed:2 LE]             bit 0 == 0   ← INVERTED, see below
    [average_speed:2 LE]                   bit 1
    [instantaneous_cadence:2 LE]           bit 2
    [average_cadence:2 LE]                 bit 3
    [total_distance:3 LE (uint24)]         bit 4
    [resistance_level:2 LE sint]           bit 5   ← 1 byte in some versions, see below
    [instantaneous_power:2 LE sint]        bit 6
    [average_power:2 LE sint]              bit 7
    [total_energy:2 LE + per_hour:2 LE
     + per_minute:1]                       bit 8
    [heart_rate:1]                         bit 9
    [metabolic_equivalent:1]               bit 10
    [elapsed_time:2 LE]                    bit 11
    [remaining_time:2 LE]                  bit 12

Resolutions on the wire:
    speed     — 0.01 km/h units
    cadence   — 0.5 RPM units
    distance  — meters (uint24)
    power     — watts (sint16)
    energy/hr — kcal, kcal/h, kcal/min (uint8 for /min)
    HR        — bpm (uint8)
    MET       — 0.1 units (uint8)
    times     — seconds (uint16)

THE BIT 0 TRAP:
    Almost every other "Present" flag in BLE follows the rule
    "bit set ⇒ field present". FTMS Indoor Bike Data inverts this for the
    *Instantaneous Speed* field: bit 0 is named "More Data" and means the
    OPPOSITE — when 0, speed IS present (the default), when 1, speed is NOT
    present and the sensor is splitting a single record across multiple
    notifications. Treat this as the project's most failure-prone bit.

RESISTANCE LEVEL:
    The Bluetooth SIG's current definition makes it one byte, v1.0 of the service
    two. Misreading it would shift the power behind it by a byte.
"""

from __future__ import annotations

from dataclasses import dataclass

from sensors.profiles._reader import PayloadReader

CHARACTERISTIC_UUID = "00002ad2-0000-1000-8000-00805f9b34fb"
SERVICE_UUID = "00001826-0000-1000-8000-00805f9b34fb"


# Flag → size in bytes.
_AFTER_RESISTANCE = {
    0x0040: 2,
    0x0080: 2,
    0x0100: 5,
    0x0200: 1,
    0x0400: 1,
    0x0800: 2,
    0x1000: 2,
}


@dataclass
class IndoorBikeReading:
    instantaneous_speed_kmh: float | None = None
    average_speed_kmh: float | None = None
    instantaneous_cadence_rpm: float | None = None
    average_cadence_rpm: float | None = None
    total_distance_m: int | None = None
    resistance_level: int | None = None
    instantaneous_power_w: int | None = None
    average_power_w: int | None = None
    total_energy_kcal: int | None = None
    energy_per_hour_kcal: int | None = None
    energy_per_minute_kcal: int | None = None
    heart_rate_bpm: int | None = None
    metabolic_equivalent: float | None = None
    elapsed_time_s: int | None = None
    remaining_time_s: int | None = None


def parse(data: bytes) -> IndoorBikeReading:
    if len(data) < 2:
        raise ValueError(f"FTMS Indoor Bike Data payload too short: {len(data)} bytes")

    r = PayloadReader(data, "FTMS Indoor Bike Data")
    flags = r.uint(2)

    out = IndoorBikeReading()

    # See "THE BIT 0 TRAP" in the module docstring: speed is present when the
    # bit is CLEAR.
    if (flags & 0x0001) == 0:
        out.instantaneous_speed_kmh = r.uint(2) / 100.0

    if flags & 0x0002:
        out.average_speed_kmh = r.uint(2) / 100.0

    if flags & 0x0004:
        out.instantaneous_cadence_rpm = r.uint(2) / 2.0

    if flags & 0x0008:
        out.average_cadence_rpm = r.uint(2) / 2.0

    if flags & 0x0010:
        out.total_distance_m = r.uint(3)  # uint24

    if flags & 0x0020:
        # What is left has to fit the fields that follow, which tells the size.
        following = sum(size for bit, size in _AFTER_RESISTANCE.items() if flags & bit)
        out.resistance_level = r.uint(1) if r.remaining == following + 1 else r.sint(2)

    if flags & 0x0040:
        out.instantaneous_power_w = r.sint(2)

    if flags & 0x0080:
        out.average_power_w = r.sint(2)

    if flags & 0x0100:
        out.total_energy_kcal = r.uint(2)
        out.energy_per_hour_kcal = r.uint(2)
        out.energy_per_minute_kcal = r.uint(1)

    if flags & 0x0200:
        out.heart_rate_bpm = r.uint(1)

    if flags & 0x0400:
        out.metabolic_equivalent = r.uint(1) / 10.0

    if flags & 0x0800:
        out.elapsed_time_s = r.uint(2)

    if flags & 0x1000:
        out.remaining_time_s = r.uint(2)

    return out
