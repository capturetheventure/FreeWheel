"""What a workout is: a list of segments, each with a length and a power.

Power is a fraction of the rider's FTP (functional threshold power, about what
they can hold for an hour), so one workout suits everybody. Watts only come in
with `Segment.watts_at`.

Repeated intervals are written with `intervals` and become ordinary segments
that know which repetition they are. Whoever rides, draws or records a workout
only ever deals with a flat list.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from math import isfinite
from typing import Literal

SegmentKind = Literal["steady", "ramp", "free"]

# A sprint is about three times FTP. Beyond this somebody meant percent or watts.
MAX_POWER = 4.0
MAX_SEGMENTS = 500
MAX_DURATION_S = 12 * 3600
MAX_CADENCE_RPM = 200

# A ramp is climbed in steps, each held for a while: a trainer needs a few
# seconds to settle, and smaller ones can't be felt.
RAMP_STEP_W = 5
RAMP_STEP_S = 5


class WorkoutError(ValueError):
    """This can't be made into a workout. The message is for the rider."""


@dataclass(frozen=True)
class Note:
    """Something to read during a segment, from `at_s` on."""

    at_s: int
    text: str


@dataclass(frozen=True)
class Segment:
    kind: SegmentKind
    duration_s: int
    # Fractions of FTP at the beginning and at the end; the same unless it is a
    # ramp. None in a free segment, where the road decides.
    start: float | None = None
    end: float | None = None
    cadence_rpm: int | None = None
    notes: tuple[Note, ...] = ()
    # For the hard part of a repeated interval: which one it is, of how many.
    rep: int | None = None
    reps: int | None = None

    def __post_init__(self) -> None:
        if self.duration_s < 1:
            raise WorkoutError("A part of the workout has no length.")
        if self.kind == "free":
            return
        for power in (self.start, self.end):
            if power is None or not isfinite(power) or not 0 <= power <= MAX_POWER:
                raise WorkoutError(
                    f"A part of the workout asks for {power} times FTP. "
                    f"FreeWheel takes 0 to {MAX_POWER:g}."
                )

    def watts_at(self, elapsed_s: float, ftp_w: float) -> int | None:
        """What to hold `elapsed_s` into the segment. None in a free one."""
        if self.start is None or self.end is None:
            return None
        first, last = self.start * ftp_w, self.end * ftp_w
        steps = self._steps(abs(last - first))
        if steps == 1:
            return round((first + last) / 2)
        step = min(max(int(elapsed_s / self.duration_s * steps), 0), steps - 1)
        return round(first + (last - first) * step / (steps - 1))

    def _steps(self, change_w: float) -> int:
        """The first step is at the beginning's power, the last at the end's."""
        by_power = round(change_w / RAMP_STEP_W) + 1
        return max(1, min(by_power, self.duration_s // RAMP_STEP_S))


@dataclass(frozen=True)
class FtpTest:
    """The workout gets harder until the rider has to stop. Their FTP is about
    `share` of the best minute from segment `first` on."""

    first: int
    share: float


@dataclass(frozen=True)
class Workout:
    id: str
    name: str
    segments: tuple[Segment, ...]
    description: str | None = None
    test: FtpTest | None = field(default=None)

    def __post_init__(self) -> None:
        if not self.segments:
            raise WorkoutError("There is nothing to ride in this workout.")
        if len(self.segments) > MAX_SEGMENTS:
            raise WorkoutError(f"This workout has more than {MAX_SEGMENTS} parts.")
        if self.duration_s > MAX_DURATION_S:
            raise WorkoutError(f"This workout is longer than {MAX_DURATION_S // 3600} hours.")

    @property
    def duration_s(self) -> int:
        return sum(s.duration_s for s in self.segments)


# --- Shorthand for writing them ----------------------------------------------


def steady(duration_s: int, power: float, text: str = "", cadence: int | None = None) -> Segment:
    return Segment("steady", duration_s, power, power, cadence, _notes(text))


def ramp(
    duration_s: int, start: float, end: float, text: str = "", cadence: int | None = None
) -> Segment:
    return Segment("ramp", duration_s, start, end, cadence, _notes(text))


def free(duration_s: int, text: str = "") -> Segment:
    return Segment("free", duration_s, notes=_notes(text))


def intervals(
    repeat: int,
    on: tuple[int, float],
    off: tuple[int, float],
    *,
    on_text: str = "",
    off_text: str = "",
    cadence: int | None = None,
    off_cadence: int | None = None,
) -> tuple[Segment, ...]:
    """`repeat` times `on` and then `off`, each as seconds and power."""
    if not 1 <= repeat <= MAX_SEGMENTS // 2:
        raise WorkoutError(f"An interval can be repeated 1 to {MAX_SEGMENTS // 2} times.")
    hard = [
        Segment("steady", on[0], on[1], on[1], cadence, _notes(on_text), rep, repeat)
        for rep in range(1, repeat + 1)
    ]
    easy = steady(off[0], off[1], off_text, off_cadence)
    return tuple(part for each in hard for part in (each, easy))


def _notes(text: str) -> tuple[Note, ...]:
    return (Note(0, text),) if text else ()
