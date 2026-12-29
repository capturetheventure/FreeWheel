"""Times climbs and laps, and says which are a rider's best.

An **effort** is one go at a stretch of road: a climb, or a whole lap (the whole route, if it
isn't a loop). It starts when the rider crosses the line at the foot and ends when they cross
the one at the top. Both moments are worked out between two ticks, so it makes no difference how
often there is one. Every lap is a new go. Who is put into the middle of a stretch,
or jumps out of it, has no effort there.

The time is riding time, in which pauses don't show. That is why they matter for what counts:

* A climb with a pause in it, by hand or automatic, has a time but is no record: whoever
  rests halfway up is rested for the other half.
* A lap may have stops of up to a tenth of its time, because fetching water on a long lap is
  part of riding it, while laps ridden in pieces aren't laps.

The power may come from anywhere. In ERG and in workouts too, the speed follows from the
rider's power and the real gradient.

No I/O and no asyncio here. `bridge.records_desk` connects this to the ride.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace
from math import ceil
from typing import Literal

from recording.ride import BREAK_S
from routes import Climb, Route, same_road

# Two climbs are the same one if they start, and end, this close to each other.
SAME_SPOT_M = 50.0

# Stops may take up this much of a lap's time.
MAX_STOPPED_SHARE = 0.1

# Times on the way, to know at any point how it went last time. A lap of 50 km has one every
# 500 m, which in between is still within a second or two.
SPLIT_EVERY_M = 100.0
MIN_SPLITS = 10
MAX_SPLITS = 100

# Nobody rides this fast. It is a jump, even after a tick that came late.
JUMP_MPS = 60.0
JUMP_M = 5.0

# A difference shown in whole seconds only changes when it is this far off, or it would
# flicker between two of them.
RESTLESS_S = 0.75

Kind = Literal["climb", "lap"]


@dataclass(frozen=True)
class Effort:
    kind: Kind
    name: str
    lap: int  # from 1
    start_m: float  # on the route
    length_m: float
    started_at_s: float  # riding time since the ride began
    time_s: float
    # At even distances, the last one at the end. Seconds since the start of the effort.
    splits_s: tuple[float, ...]
    # There was a pause in it, and for how long.
    paused: bool = False
    stopped_s: float = 0.0
    # The time to beat back then; None if there was none.
    best_s: float | None = None
    is_record: bool = False

    @property
    def counts(self) -> bool:
        if self.kind == "climb":
            return not self.paused
        return self.stopped_s <= MAX_STOPPED_SHARE * self.time_s

    def after(self, share: float) -> float:
        """When this share of the way was done, from 0 to 1."""
        at = min(max(share, 0.0), 1.0) * len(self.splits_s)
        i = min(int(at), len(self.splits_s) - 1)
        before = self.splits_s[i - 1] if i > 0 else 0.0
        return before + (self.splits_s[i] - before) * (at - i)


@dataclass(frozen=True)
class RiddenRoad:
    """A saved ride, as far as records go."""

    ride_id: str
    profile_id: str
    road: str  # `Route.fingerprint`
    efforts: tuple[Effort, ...]


@dataclass(frozen=True)
class Bests:
    """A rider's best efforts on one road."""

    climbs: tuple[Effort | None, ...]  # one for each of the route's
    lap: Effort | None = None


def best_lap(road: str, profile_id: str, rides: Iterable[RiddenRoad]) -> Effort | None:
    return _fastest(e for e in _that_count(road, profile_id, rides) if e.kind == "lap")


def bests_on(route: Route, profile_id: str, rides: Iterable[RiddenRoad]) -> Bests:
    efforts = _that_count(route.fingerprint, profile_id, rides)
    return Bests(
        climbs=tuple(
            _fastest(e for e in efforts if e.kind == "climb" and _is_on(e, climb, route))
            for climb in route.climbs
        ),
        lap=_fastest(e for e in efforts if e.kind == "lap"),
    )


def _that_count(road: str, profile_id: str, rides: Iterable[RiddenRoad]) -> list[Effort]:
    return [
        effort
        for ride in rides
        if ride.profile_id == profile_id and same_road(ride.road, road)
        for effort in ride.efforts
        if effort.counts
    ]


def _fastest(efforts: Iterable[Effort]) -> Effort | None:
    return min(efforts, key=lambda e: e.time_s, default=None)


def _is_on(effort: Effort, climb: Climb, route: Route) -> bool:
    apart = abs(effort.start_m - climb.start_m)
    if route.is_loop:
        apart = min(apart, route.total_distance_m - apart)
    return apart <= SAME_SPOT_M and abs(effort.length_m - climb.length_m) <= SAME_SPOT_M


@dataclass
class UnderWay:
    """An effort that has begun."""

    kind: Kind
    climb: int | None  # which of the route's; None: the lap
    name: str
    lap: int
    line_m: float  # where it began, in metres since the start of the ride
    start_m: float
    length_m: float
    started_at_s: float
    best: Effort | None
    splits_s: list[float] = field(default_factory=list)
    paused: bool = False
    stopped_s: float = 0.0
    # Seconds behind the best time, or ahead if below 0. None without one, and at first.
    behind_s: int | None = None

    def look(self, elapsed_s: float, distance_m: float) -> None:
        """Compares with the best time, from the first split on."""
        if self.best is None or not self.splits_s:
            return
        share = (distance_m - self.line_m) / self.length_m
        behind = elapsed_s - self.started_at_s - self.best.after(share)
        if self.behind_s is None or abs(behind - self.behind_s) >= RESTLESS_S:
            self.behind_s = round(behind)


class EffortTimer:
    """The efforts of one ride. `bests` are those from before it; None if nobody has said who
    is riding, and then there are times but no records."""

    def __init__(self, route: Route, bests: Bests | None = None) -> None:
        self.finished: list[Effort] = []
        self.under_way: list[UnderWay] = []
        self.bests = bests
        self._route = route
        # Where one was last, and when: riding time and Unix time.
        self._distance_m = 0.0
        self._elapsed_s = 0.0
        self._wall_s: float | None = None
        self._paused = False

    def pause(self) -> None:
        """Call at every tick of a paused ride, instead of `tick`."""
        self._paused = True
        for each in self.under_way:
            each.paused = True  # how long it was shows at the next tick

    def tick(self, elapsed_s: float, distance_m: float, wall_s: float) -> list[Effort]:
        """How far the ride is by now. Returns the efforts that have ended since the last
        call."""
        if self._wall_s is None:
            self._wall_s = wall_s - elapsed_s
        ridden_m, took_s = distance_m - self._distance_m, elapsed_s - self._elapsed_s
        if ridden_m < 0 or took_s < 0 or ridden_m > JUMP_M + JUMP_MPS * took_s:
            self.under_way.clear()
            self._stand_at(elapsed_s, distance_m, wall_s)
            return []

        self._note_rest(wall_s - self._wall_s - took_s)
        ended = self._ride_to(elapsed_s, distance_m) if ridden_m > 0 else []
        self._stand_at(elapsed_s, distance_m, wall_s)
        for each in self.under_way:
            each.look(elapsed_s, distance_m)
        return ended

    # ---- inside ----------------------------------------------------------

    def _stand_at(self, elapsed_s: float, distance_m: float, wall_s: float) -> None:
        self._elapsed_s, self._distance_m, self._wall_s = elapsed_s, distance_m, wall_s
        self._paused = False

    def _note_rest(self, still_s: float) -> None:
        # A computer that slept is a pause too, one that nobody asked for.
        if not self._paused and still_s < BREAK_S:
            return
        for each in self.under_way:
            each.paused = True
            each.stopped_s += max(still_s, 0.0)

    def _ride_to(self, elapsed_s: float, distance_m: float) -> list[Effort]:
        """Everything that was crossed on the way there, in this order."""
        ended = []
        # A line counts as crossed once it is behind one, and the start of the ride as well.
        for each in list(self.under_way):
            if effort := self._carry_on(each, elapsed_s, distance_m):
                ended.append(effort)
        for climb, start_m in self._starts():
            line_m = self._next(start_m)
            if line_m is None or line_m >= distance_m:
                continue
            if any(each.climb == climb for each in self.under_way):
                continue
            each = self._begin(climb, line_m, elapsed_s, distance_m)
            self.under_way.append(each)
            if effort := self._carry_on(each, elapsed_s, distance_m):
                ended.append(effort)
        return ended

    def _starts(self) -> Sequence[tuple[int | None, float]]:
        return [(None, 0.0), *((i, c.start_m) for i, c in enumerate(self._route.climbs))]

    def _next(self, start_m: float) -> float | None:
        """The next time one gets to this spot of the route, in metres since the start."""
        if self._distance_m <= start_m:
            return start_m
        if not self._route.is_loop:
            return None
        lap_m = self._route.total_distance_m
        return start_m + ceil((self._distance_m - start_m) / lap_m) * lap_m

    def _begin(
        self, climb: int | None, line_m: float, elapsed_s: float, distance_m: float
    ) -> UnderWay:
        route = self._route
        what = None if climb is None else route.climbs[climb]
        best = self.bests and (self.bests.lap if climb is None else self.bests.climbs[climb])
        lap = int(line_m / route.total_distance_m + 1e-9) + 1
        return UnderWay(
            kind="climb" if what else "lap",
            climb=climb,
            name=what.name if what else f"Lap {lap}" if route.is_loop else "The whole route",
            lap=lap,
            line_m=line_m,
            start_m=what.start_m if what else 0.0,
            length_m=what.length_m if what else route.total_distance_m,
            started_at_s=self._time_at(line_m, elapsed_s, distance_m),
            best=best,
        )

    def _carry_on(self, each: UnderWay, elapsed_s: float, distance_m: float) -> Effort | None:
        """Notes the splits up to here, the last of which is the end."""
        count = _split_count(each.length_m)
        while len(each.splits_s) < count:
            line_m = each.line_m + each.length_m * (len(each.splits_s) + 1) / count
            if line_m >= distance_m:
                return None
            at_s = self._time_at(line_m, elapsed_s, distance_m)
            each.splits_s.append(at_s - each.started_at_s)
        self.under_way.remove(each)
        return self._end(each)

    def _time_at(self, line_m: float, elapsed_s: float, distance_m: float) -> float:
        share = (line_m - self._distance_m) / (distance_m - self._distance_m)
        return self._elapsed_s + share * (elapsed_s - self._elapsed_s)

    def _end(self, each: UnderWay) -> Effort:
        effort = Effort(
            kind=each.kind,
            name=each.name,
            lap=each.lap,
            start_m=each.start_m,
            length_m=each.length_m,
            started_at_s=each.started_at_s,
            time_s=each.splits_s[-1],
            splits_s=tuple(each.splits_s),
            paused=each.paused,
            stopped_s=each.stopped_s,
            best_s=each.best.time_s if each.best else None,
        )
        beaten = effort.best_s is None or effort.time_s < effort.best_s
        if self.bests is not None and effort.counts and beaten:
            effort = replace(effort, is_record=True)
            self.bests = _with(self.bests, each.climb, effort)
        self.finished.append(effort)
        return effort


def _split_count(length_m: float) -> int:
    return min(max(round(length_m / SPLIT_EVERY_M), MIN_SPLITS), MAX_SPLITS)


def _with(bests: Bests, climb: int | None, effort: Effort) -> Bests:
    if climb is None:
        return replace(bests, lap=effort)
    climbs = list(bests.climbs)
    climbs[climb] = effort
    return replace(bests, climbs=tuple(climbs))
