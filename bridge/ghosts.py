"""Which earlier ride rides along as a ghost.

A ride can be a ghost on the road it was ridden on, for the rider who rode it. The best one
is the one with the fastest first lap (the whole route, if it isn't a loop): the ghost starts
where every ride does, so a fast third lap would be of no use to race against. Many rides end
before the first lap does. As long as there are only those, the best is the one that got
furthest, because it is company for longest.

No I/O and no asyncio here. `bridge.ghost_desk` connects this to the files and the clients.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from bridge.records import Effort

OFF = "off"
BEST = "best"

# A ride that ended before this and has no lap was a try, not a ride.
MIN_DISTANCE_M = 500.0


@dataclass(frozen=True)
class PastRide:
    """A saved ride, as far as ghosts go."""

    ride_id: str
    profile_id: str
    road: str  # `Route.fingerprint`
    started_at_s: int  # Unix time
    duration_s: float
    distance_m: float
    lap_s: float | None  # the first one, if it counts


def first_lap(efforts: Sequence[Effort]) -> float | None:
    times = (e.time_s for e in efforts if e.kind == "lap" and e.lap == 1 and e.counts)
    return next(times, None)


def best_first(rides: Sequence[PastRide]) -> list[PastRide]:
    """Those of one rider on one road that can be a ghost."""
    return sorted(
        (r for r in rides if r.lap_s is not None or r.distance_m >= MIN_DISTANCE_M),
        key=lambda r: (0, r.lap_s) if r.lap_s is not None else (1, -r.distance_m),
    )


def in_order_of_choice(choice: str, rides: Sequence[PastRide]) -> list[PastRide]:
    """The one to take, and after it those to take instead if it can't be read. `choice` is
    `OFF`, `BEST` or a ride's id. One that isn't there, or was ridden on another road, is
    no reason to ride alone."""
    if choice == OFF:
        return []
    order = best_first(rides)
    return sorted(order, key=lambda ride: ride.ride_id != choice)
