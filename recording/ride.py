"""What a recorded ride consists of, and the numbers that sum it up."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from itertools import pairwise

# Between two samples, real time can exceed riding time: the ride was paused,
# or the computer slept. Below this it's only the rounding of timestamps.
BREAK_S = 2.0


@dataclass(frozen=True)
class Sample:
    """The ride at one moment. The fields are also the journal's line format:
    give new ones a default, so that older journals can still be recovered."""

    timestamp_s: int  # Unix time; strictly increasing within a ride
    elapsed_s: float  # riding time since the start, without pauses
    power_w: float
    cadence_rpm: float
    speed_mps: float
    distance_m: float
    hr_bpm: int | None = None
    # Only known when riding a route.
    elevation_m: float | None = None
    lat_deg: float | None = None
    lon_deg: float | None = None
    # Counts up where a part of a workout ends.
    lap: int = 0


@dataclass(frozen=True)
class RideSummary:
    duration_s: float  # riding time, without pauses
    distance_m: float
    avg_power_w: float
    max_power_w: float
    avg_hr_bpm: float | None  # None: no heart rate was recorded
    max_hr_bpm: int | None
    # Leaves out coasting, as bike computers do. None: never pedalled.
    avg_cadence_rpm: float | None
    max_cadence_rpm: float
    energy_kj: float  # mechanical work at the pedals
    elevation_gain_m: float | None  # None: no route


def is_break(before: Sample, after: Sample) -> bool:
    real = after.timestamp_s - before.timestamp_s
    return real - (after.elapsed_s - before.elapsed_s) >= BREAK_S


def summarize(samples: Sequence[Sample]) -> RideSummary:
    """Averages are over riding time: each sample counts for the time since
    the one before it, so a missed or an extra sample doesn't skew them."""
    first, last = samples[0], samples[-1]
    energy_j = sum(s.power_w * dt for s, dt in _with_durations(samples))
    duration = last.elapsed_s - first.elapsed_s
    heart_rates = [s.hr_bpm for s in samples if s.hr_bpm is not None]
    elevations = [s.elevation_m for s in samples if s.elevation_m is not None]
    return RideSummary(
        duration_s=duration,
        distance_m=last.distance_m,
        avg_power_w=energy_j / duration if duration > 0 else 0.0,
        max_power_w=max(s.power_w for s in samples),
        avg_hr_bpm=_mean((s.hr_bpm, dt) for s, dt in _with_durations(samples) if s.hr_bpm),
        max_hr_bpm=max(heart_rates, default=None),
        avg_cadence_rpm=_mean(
            (s.cadence_rpm, dt) for s, dt in _with_durations(samples) if s.cadence_rpm > 0
        ),
        max_cadence_rpm=max(s.cadence_rpm for s in samples),
        energy_kj=energy_j / 1000,
        # Every rise counts: `routes` has already smoothed the noise away.
        elevation_gain_m=sum(max(b - a, 0.0) for a, b in pairwise(elevations))
        if elevations
        else None,
    )


def _with_durations(samples: Sequence[Sample]) -> Iterator[tuple[Sample, float]]:
    return ((b, b.elapsed_s - a.elapsed_s) for a, b in pairwise(samples))


def _mean(weighted: Iterator[tuple[float, float]]) -> float | None:
    pairs = list(weighted)
    total = sum(weight for _, weight in pairs)
    return sum(value * weight for value, weight in pairs) / total if total > 0 else None
