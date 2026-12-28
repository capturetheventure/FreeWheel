"""Takes the rider through a workout: which segment it is, what to hold, and how
well that went.

    none → chosen → running → finished or left → none

A workout is chosen between rides, starts with the ride and is over at the
latest when that ends. Nothing is left of it for the next one: like ERG, it has
to be asked for.

The clock is the ride's own (`FusedState.ride_time_s`), which stands still in a
pause and while the computer sleeps, so the workout does too. The player only
says what the trainer should hold (`target_w`); `bridge.trainer.TrainerDriver`
does it, and keeps the trainer flat whenever nobody is riding.

No asyncio here.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from math import ceil

from bridge.messages import WorkoutPartData, WorkoutResultData, WorkoutStateData
from workouts import Workout

# One press of a shifter.
INTENSITY_STEP_PCT = 2
MIN_INTENSITY_PCT = 50
MAX_INTENSITY_PCT = 150

# The highest target the protocol accepts.
_MAX_TARGET_W = 2000

# When a target counts as held: this close to it, on average over a few seconds,
# whichever is more. Trainers and legs both take a moment to get to a new one.
HELD_WITHIN = 0.05
HELD_WITHIN_W = 10
SMOOTH_S = 5.0
SETTLE_S = 10.0

_MINUTE_S = 60.0
# A test given up sooner than this into its ramp says nothing.
_MIN_TEST_S = 300.0


@dataclass
class _Part:
    """What was ridden of a segment. Joules rather than watts, so that it can be
    added up."""

    seconds: float = 0.0
    asked_j: float = 0.0
    done_j: float = 0.0


class _BestMinute:
    """The highest average power over a minute."""

    def __init__(self) -> None:
        self._recent: deque[tuple[float, float]] = deque()  # seconds, joules
        self._seconds = 0.0
        self._joules = 0.0
        self.total_s = 0.0
        self.watts: float | None = None

    def add(self, seconds: float, watts: float) -> None:
        self._recent.append((seconds, watts * seconds))
        self.total_s += seconds
        self._seconds += seconds
        self._joules += watts * seconds
        while self._seconds - self._recent[0][0] >= _MINUTE_S - 1e-6:
            s, j = self._recent.popleft()
            self._seconds -= s
            self._joules -= j
        if self._seconds >= _MINUTE_S - 1e-6:
            self.watts = max(self.watts or 0.0, self._joules / self._seconds)


class WorkoutPlayer:
    def __init__(self) -> None:
        self._workout: Workout | None = None
        self._clear()

    def _clear(self) -> None:
        self._state = "none" if self._workout is None else "chosen"
        self._ftp_w = 0
        self._intensity_pct = 100
        self._index = 0
        self._began_s = 0.0  # when the segment did, on the ride's clock
        self._now_s = 0.0
        self._parts: list[_Part] = []
        self._recent: deque[tuple[float, float]] = deque()
        self._judged_s = 0.0
        self._held_s = 0.0
        self._best = _BestMinute()
        self._skipped = 0
        self._test_spoilt = False

    # ---- choosing, between rides -----------------------------------------

    @property
    def workout(self) -> Workout | None:
        return self._workout

    def choose(self, workout: Workout | None) -> None:
        self._workout = workout
        self._clear()

    # ---- the ride --------------------------------------------------------

    @property
    def running(self) -> bool:
        """Also while the ride is paused."""
        return self._state == "running"

    def start(self, ftp_w: int) -> None:
        """With the ride. Does nothing if no workout is chosen."""
        if self._workout is None:
            return
        self._clear()
        self._state = "running"
        self._ftp_w = ftp_w
        self._parts = [_Part() for _ in self._workout.segments]

    def advance(self, ride_time_s: float, power_w: float) -> bool:
        """Up to `ride_time_s`, during which the rider did `power_w`. Returns
        whether another segment has begun, or the time after the last."""
        if not self.running:
            return False
        before = self._index
        since, self._now_s = self._now_s, max(ride_time_s, self._now_s)
        self._judge(since, self._now_s - since, power_w)
        while self.running and self._now_s >= self._ends_s:
            # From when it ended, not from now: late ticks mustn't add up.
            self._next(self._ends_s)
        return self._index != before or not self.running

    def skip(self, segment: int) -> bool:
        """On to the next one, if `segment` is still the one being ridden.
        Returns whether it did."""
        if not self.running or segment != self._index:
            return False
        self._skipped += 1
        test = self._workout.test
        if test is not None and segment >= test.first:
            # Whoever leaves out steps arrives at the hard ones with fresh legs.
            self._test_spoilt = True
        self._next(self._now_s)
        return True

    def leave(self) -> bool:
        """Ride on without it. Returns whether there was one to leave."""
        if not self.running:
            return False
        self._state = "left"
        return True

    def shift(self, steps: int) -> bool:
        """The whole workout harder, or easier if negative. False where there is
        nothing to scale, so that a shift is one of gears: without a workout, and
        while it leaves the rider to the road."""
        if self.target_w is None:
            return False
        pct = self._intensity_pct + steps * INTENSITY_STEP_PCT
        self._intensity_pct = max(MIN_INTENSITY_PCT, min(MAX_INTENSITY_PCT, pct))
        return True

    @property
    def target_w(self) -> int | None:
        """What to hold now. None if that is up to the rider and the road."""
        if not self.running:
            return None
        return self._watts(self._index, self._now_s - self._began_s)

    # ---- what clients are told -------------------------------------------

    def snapshot(self) -> WorkoutStateData:
        if self._workout is None:
            return WorkoutStateData()
        if self._state == "chosen":
            return WorkoutStateData(state="chosen", workout_id=self._workout.id)
        data = WorkoutStateData(
            state=self._state,
            workout_id=self._workout.id,
            ftp_w=self._ftp_w,
            intensity_pct=self._intensity_pct,
        )
        if not self.running:
            return data
        segments = self._workout.segments
        later_s = sum(s.duration_s for s in segments[self._index + 1 :])
        # Rounded up, so that it says 1 until the very end.
        left_s = max(1, ceil(self._ends_s - self._now_s - 1e-6))
        has_next = self._index + 1 < len(segments)
        return data.model_copy(
            update={
                "segment": self._index,
                "target_w": self.target_w,
                "segment_left_s": left_s,
                "workout_left_s": left_s + later_s,
                "next_target_w": self._watts(self._index + 1, 0) if has_next else None,
            }
        )

    def result(self) -> WorkoutResultData | None:
        """What came of it so far. None if the ride had no workout."""
        if self._workout is None or self._state == "chosen":
            return None
        ridden = [
            WorkoutPartData(
                duration_s=round(part.seconds, 1),
                target_w=None if segment.start is None else round(part.asked_j / part.seconds, 1),
                power_w=round(part.done_j / part.seconds, 1),
            )
            for segment, part in zip(self._workout.segments, self._parts, strict=True)
            if part.seconds >= 1
        ]
        test = self._workout.test
        valid = self._best.total_s >= _MIN_TEST_S and not self._test_spoilt
        best_w = self._best.watts if valid else None
        return WorkoutResultData(
            name=self._workout.name,
            ftp_w=self._ftp_w,
            intensity_pct=self._intensity_pct,
            completed=self._state == "finished",
            skipped=self._skipped,
            held_pct=round(100 * self._held_s / self._judged_s, 1) if self._judged_s > 0 else None,
            parts=ridden,
            suggested_ftp_w=round(best_w * test.share) if test and best_w else None,
        )

    # ---- internals -------------------------------------------------------

    @property
    def _ends_s(self) -> float:
        return self._began_s + self._workout.segments[self._index].duration_s

    def _next(self, now_s: float) -> None:
        if self._index + 1 == len(self._workout.segments):
            self._state = "finished"
            return
        self._index += 1
        self._began_s = now_s
        self._recent.clear()

    def _watts(self, index: int, elapsed_s: float) -> int | None:
        ftp_w = self._ftp_w * self._intensity_pct / 100
        watts = self._workout.segments[index].watts_at(elapsed_s, ftp_w)
        return None if watts is None else min(watts, _MAX_TARGET_W)

    def _judge(self, since_s: float, seconds: float, power_w: float) -> None:
        if seconds <= 0:
            return
        part = self._parts[self._index]
        elapsed_s = since_s - self._began_s
        target_w = self._watts(self._index, elapsed_s)
        part.seconds += seconds
        part.done_j += power_w * seconds
        test = self._workout.test
        if test is not None and self._index >= test.first:
            self._best.add(seconds, power_w)
        if target_w is None:
            return
        part.asked_j += target_w * seconds
        self._recent.append((since_s, power_w))
        while self._recent[0][0] < since_s - SMOOTH_S:
            self._recent.popleft()
        if elapsed_s < SETTLE_S:
            return
        mean_w = sum(w for _, w in self._recent) / len(self._recent)
        self._judged_s += seconds
        if abs(mean_w - target_w) <= max(target_w * HELD_WITHIN, HELD_WITHIN_W):
            self._held_s += seconds
