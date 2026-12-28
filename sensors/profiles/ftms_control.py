"""Fitness Machine Control Point (characteristic 0x2AD9, service 0x1826 — FTMS).

The one characteristic we *write*: it tells the trainer how hard to resist.
Pure bytes in / bytes out — the connection side lives in `sensors.control`.

Specs:
    [FTMS] Bluetooth Fitness Machine Service v1.0.1
           4.3.1.2    Target Setting Features (what the machine can do)
           4.16.1     op codes and parameter formats (Table 4.15)
           4.16.2.18  simulation parameters (Table 4.20)
           4.16.2.22  response indication and result codes (Tables 4.23, 4.24)
           4.17       Fitness Machine Status (Table 4.26)
    [GSS]  GATT Specification Supplement, 3.230 (Supported Power Range)

Request layout: [op_code:1][parameter:0..18], little-endian. The ones we use:

    0x00  Request Control         —  must succeed before anything else is allowed
    0x01  Reset                   —  back to defaults; also gives up control
    0x04  Set Target Resistance   [level:1 uint], beyond that            as in the
          Level                   [level:2 sint]                         range
    0x05  Set Target Power        [watts:2 sint]                         1 W
    0x07  Start or Resume         —
    0x08  Stop or Pause           [1 = stop, 2 = pause : 1]
    0x11  Set Indoor Bike         [wind_speed:2 sint]                    0.001 m/s
          Simulation Parameters   [grade:2 sint]                         0.01 %
                                  [rolling resistance Crr:1 uint]        0.0001
                                  [wind resistance Cw:1 uint]            0.01

Every request is answered by an *indication* on the same characteristic:

    [0x80][request_op_code:1][result_code:1][response parameter:0..17]

Out-of-range values: the encoders REFUSE (ValueError) anything the wire format
can't carry, because a silently wrapped sint16 turns a climb into a descent.
Clamping to something sensible is a decision for the caller, who knows what
the number means. The one clamp in here is `PowerRange.clamp`, whose limits
come from the trainer itself.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import IntEnum

from sensors.profiles._reader import PayloadReader

CONTROL_POINT_UUID = "00002ad9-0000-1000-8000-00805f9b34fb"
STATUS_UUID = "00002ada-0000-1000-8000-00805f9b34fb"
FEATURE_UUID = "00002acc-0000-1000-8000-00805f9b34fb"
SUPPORTED_RESISTANCE_RANGE_UUID = "00002ad6-0000-1000-8000-00805f9b34fb"
SUPPORTED_POWER_RANGE_UUID = "00002ad8-0000-1000-8000-00805f9b34fb"


class OpCode(IntEnum):
    REQUEST_CONTROL = 0x00
    RESET = 0x01
    SET_TARGET_RESISTANCE = 0x04
    SET_TARGET_POWER = 0x05
    START_OR_RESUME = 0x07
    STOP_OR_PAUSE = 0x08
    SET_SIMULATION_PARAMETERS = 0x11
    RESPONSE = 0x80


class ResultCode(IntEnum):
    SUCCESS = 0x01
    OP_CODE_NOT_SUPPORTED = 0x02
    INVALID_PARAMETER = 0x03
    OPERATION_FAILED = 0x04
    CONTROL_NOT_PERMITTED = 0x05


class StatusCode(IntEnum):
    """The Fitness Machine Status messages that concern us."""

    RESET = 0x01
    STOPPED_OR_PAUSED_BY_USER = 0x02
    STARTED_BY_USER = 0x04
    TARGET_RESISTANCE_CHANGED = 0x07
    TARGET_POWER_CHANGED = 0x08
    SIMULATION_PARAMETERS_CHANGED = 0x12
    CONTROL_LOST = 0xFF


# ---------------------------------------------------------------------------
# Requests
# ---------------------------------------------------------------------------


def request_control() -> bytes:
    return bytes([OpCode.REQUEST_CONTROL])


def reset() -> bytes:
    return bytes([OpCode.RESET])


def start_or_resume() -> bytes:
    return bytes([OpCode.START_OR_RESUME])


def stop() -> bytes:
    return bytes([OpCode.STOP_OR_PAUSE, 0x01])


def pause() -> bytes:
    return bytes([OpCode.STOP_OR_PAUSE, 0x02])


def set_target_power(watts: int) -> bytes:
    return bytes([OpCode.SET_TARGET_POWER]) + _field("target power", watts, 1, 2, signed=True)


def set_target_resistance(level: int, *, two_bytes: bool) -> bytes:
    """`level` in whatever unit the trainer's `ResistanceRange` has. The standard has
    changed its mind about the size of this field."""
    size = 2 if two_bytes else 1
    return bytes([OpCode.SET_TARGET_RESISTANCE]) + _field(
        "resistance level", level, 1, size, signed=two_bytes
    )


def set_simulation_parameters(
    *, grade_pct: float, wind_speed_mps: float, crr: float, cw: float
) -> bytes:
    return (
        bytes([OpCode.SET_SIMULATION_PARAMETERS])
        + _field("wind speed", wind_speed_mps, 1000, 2, signed=True)
        + _field("grade", grade_pct, 100, 2, signed=True)
        + _field("rolling resistance", crr, 10_000, 1, signed=False)
        + _field("wind resistance", cw, 100, 1, signed=False)
    )


def _field(what: str, value: float, per_unit: int, size: int, *, signed: bool) -> bytes:
    try:
        return round(value * per_unit).to_bytes(size, "little", signed=signed)
    except (OverflowError, ValueError) as e:  # ValueError: round(nan)
        raise ValueError(f"{what} {value} does not fit its FTMS field") from e


# ---------------------------------------------------------------------------
# Response indication
# ---------------------------------------------------------------------------


_BARE_REFUSALS = frozenset(ResultCode) - {ResultCode.SUCCESS}


@dataclass(frozen=True)
class ControlResponse:
    request_op_code: int
    result_code: int  # kept raw: a machine may send reserved values

    @property
    def ok(self) -> bool:
        return self.result_code == ResultCode.SUCCESS

    @property
    def result_name(self) -> str:
        try:
            return ResultCode(self.result_code).name.lower().replace("_", " ")
        except ValueError:
            return f"unknown result code 0x{self.result_code:02X}"


def parse_response(data: bytes, pending: int | None = None) -> ControlResponse:
    """`pending` is the op code of the request that is waiting for an answer."""
    if len(data) == 1 and pending is not None and data[0] in _BARE_REFUSALS:
        # Wahoo's KICKR CORE has been seen to answer with nothing but the result.
        return ControlResponse(request_op_code=pending, result_code=data[0])
    r = PayloadReader(data, "FTMS Control Point response")
    op_code = r.uint(1)
    if op_code != OpCode.RESPONSE:
        raise ValueError(f"FTMS Control Point response starts with 0x{op_code:02X}, expected 0x80")
    # Anything after the result code is a response parameter, which only
    # exists for op codes we don't send (spin down).
    return ControlResponse(request_op_code=r.uint(1), result_code=r.uint(1))


@dataclass(frozen=True)
class StatusMessage:
    code: int
    # The new target, in the unit of the message: watts, or percent of gradient.
    value: float | None = None


def parse_status(data: bytes) -> StatusMessage:
    r = PayloadReader(data, "FTMS Status")
    code = r.uint(1)
    if code == StatusCode.TARGET_POWER_CHANGED and r.remaining >= 2:
        return StatusMessage(code, r.sint(2))
    if code == StatusCode.SIMULATION_PARAMETERS_CHANGED and r.remaining >= 4:
        r.skip(2)
        return StatusMessage(code, r.sint(2) / 100)
    return StatusMessage(code)


# ---------------------------------------------------------------------------
# What the trainer supports
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class TargetSettingFeatures:
    power: bool  # ERG
    simulation: bool  # gradient
    resistance: bool = False  # a level without a unit


def parse_features(data: bytes) -> TargetSettingFeatures:
    r = PayloadReader(data, "FTMS Feature")
    r.skip(4)  # Fitness Machine Features: which measurements it reports
    target_settings = r.uint(4)
    return TargetSettingFeatures(
        power=bool(target_settings & (1 << 3)),
        simulation=bool(target_settings & (1 << 13)),
        resistance=bool(target_settings & (1 << 2)),
    )


@dataclass(frozen=True)
class PowerRange:
    minimum_w: int
    maximum_w: int
    increment_w: int

    def clamp(self, watts: int) -> int:
        """Nearest value the trainer accepts; outside its range it would
        answer `INVALID_PARAMETER` and keep the old resistance."""
        watts = max(self.minimum_w, min(self.maximum_w, watts))
        if self.increment_w > 1:
            steps = round((watts - self.minimum_w) / self.increment_w)
            watts = self.minimum_w + steps * self.increment_w
            if watts > self.maximum_w:
                watts -= self.increment_w
        return watts


def parse_power_range(data: bytes) -> PowerRange:
    r = PayloadReader(data, "FTMS Supported Power Range")
    out = PowerRange(minimum_w=r.sint(2), maximum_w=r.sint(2), increment_w=r.uint(2))
    if out.maximum_w <= out.minimum_w:
        # An all-zero range would clamp every ERG target to 0 W.
        raise ValueError(f"FTMS Supported Power Range is empty: {out}")
    return out


@dataclass(frozen=True)
class ResistanceRange:
    """In raw units. Versions of the standard differ in what one is (0.1 or 1) and in
    the size of the fields, but a level is set in the units of the range."""

    minimum: int
    maximum: int
    increment: int

    def at(self, share: float) -> int:
        """The level at `share` of the way from the easiest to the hardest."""
        level = self.minimum + max(0.0, min(1.0, share)) * (self.maximum - self.minimum)
        steps = round((level - self.minimum) / max(1, self.increment))
        return min(self.maximum, self.minimum + steps * max(1, self.increment))


def parse_resistance_range(data: bytes) -> ResistanceRange:
    r = PayloadReader(data, "FTMS Supported Resistance Level Range")
    if len(data) == 3:
        out = ResistanceRange(r.uint(1), r.uint(1), r.uint(1))
    else:
        out = ResistanceRange(r.sint(2), r.sint(2), r.uint(2))
    if out.maximum <= out.minimum:
        raise ValueError(f"FTMS Supported Resistance Level Range is empty: {out}")
    return out
