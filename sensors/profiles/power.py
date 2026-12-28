"""Cycling Power Measurement (characteristic 0x2A63, service 0x1818).

Spec: Bluetooth GATT Specification Supplement, section 3.62 (Cycling Power
Measurement). Field order:

    [flags:2 LE]
    [instantaneous_power:2 sint LE]   ALWAYS PRESENT
    [pedal_power_balance:1]?           bit 0
    [accumulated_torque:2 LE]?         bit 2  (1/32 Nm units)
    [wheel_revs:4 LE + wheel_event:2 LE]?   bit 4  (event time = 1/2048 s)
    [crank_revs:2 LE + crank_event:2 LE]?   bit 5  (event time = 1/1024 s)
    [extreme_force_max:2 + min:2]?     bit 6
    [extreme_torque_max:2 + min:2]?    bit 7
    [extreme_angles:3]?                bit 8
    [top_dead_spot_angle:2]?           bit 9
    [bottom_dead_spot_angle:2]?        bit 10
    [accumulated_energy:2 LE kJ]?      bit 11

Bits 1, 3, 12 are metadata (reference / source / offset compensation
indicator) and don't add bytes to the payload.

We don't expose extreme-force/torque/angle data — they're rarely emitted by
indoor trainers and their consumers (force-vector pedals like Garmin Vector)
aren't in scope yet. We do still consume their bytes from the offset so the
parser doesn't desync if a sensor surprises us.
"""

from __future__ import annotations

from dataclasses import dataclass

from sensors.profiles._reader import PayloadReader

CHARACTERISTIC_UUID = "00002a63-0000-1000-8000-00805f9b34fb"
SERVICE_UUID = "00001818-0000-1000-8000-00805f9b34fb"


@dataclass
class CyclingPowerReading:
    instantaneous_power_w: int  # sint16 watts
    pedal_power_balance_pct: float | None = None
    accumulated_torque_nm: float | None = None
    cumulative_wheel_revs: int | None = None
    last_wheel_event_s: float | None = None  # 1/2048 s resolution on the wire
    cumulative_crank_revs: int | None = None
    last_crank_event_s: float | None = None  # 1/1024 s resolution on the wire
    accumulated_energy_kj: int | None = None


def parse(data: bytes) -> CyclingPowerReading:
    if len(data) < 4:
        raise ValueError(f"CPM payload too short: {len(data)} bytes")

    r = PayloadReader(data, "CPM")
    flags = r.uint(2)
    power_w = r.sint(2)

    balance: float | None = None
    if flags & 0x0001:  # Pedal Power Balance Present
        balance = r.uint(1) / 2.0  # 0.5 % units

    torque: float | None = None
    if flags & 0x0004:  # Accumulated Torque Present
        torque = r.uint(2) / 32.0

    wheel_revs: int | None = None
    wheel_event: float | None = None
    if flags & 0x0010:  # Wheel Revolution Data Present
        wheel_revs = r.uint(4)
        wheel_event = r.uint(2) / 2048.0

    crank_revs: int | None = None
    crank_event: float | None = None
    if flags & 0x0020:  # Crank Revolution Data Present
        crank_revs = r.uint(2)
        crank_event = r.uint(2) / 1024.0

    # Skip-but-don't-parse for fields outside the indoor-trainer scope.
    # Advancing the offset matters because Accumulated Energy (bit 11) sits
    # AFTER these in the payload — if we don't consume them and the sensor
    # also reports energy, we'd misread the energy bytes.
    if flags & 0x0040:  # Extreme Force Magnitudes (max + min, sint16 each)
        r.skip(4)
    if flags & 0x0080:  # Extreme Torque Magnitudes
        r.skip(4)
    if flags & 0x0100:  # Extreme Angles (two uint12 packed into 3 bytes)
        r.skip(3)
    if flags & 0x0200:  # Top Dead Spot Angle
        r.skip(2)
    if flags & 0x0400:  # Bottom Dead Spot Angle
        r.skip(2)

    energy: int | None = None
    if flags & 0x0800:  # Accumulated Energy Present
        energy = r.uint(2)

    return CyclingPowerReading(
        instantaneous_power_w=power_w,
        pedal_power_balance_pct=balance,
        accumulated_torque_nm=torque,
        cumulative_wheel_revs=wheel_revs,
        last_wheel_event_s=wheel_event,
        cumulative_crank_revs=crank_revs,
        last_crank_event_s=crank_event,
        accumulated_energy_kj=energy,
    )
