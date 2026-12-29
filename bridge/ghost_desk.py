"""Sends clients the rides that can be a ghost, and the one that is.

Everything is read in threads, as a ride of several hours takes a good part of a second,
and the ride in progress must not notice. So the ghost comes a moment after the start. A
ghost that can't be read is no ghost, and nothing else happens.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Coroutine
from datetime import datetime

import structlog
from pydantic import BaseModel

from bridge.ghosts import BEST, OFF, PastRide, best_first, in_order_of_choice
from bridge.messages import (
    GhostLoadedData,
    GhostLoadedMsg,
    GhostRideData,
    GhostsListData,
    GhostsListMsg,
    GhostTrackData,
)
from bridge.profile_store import Profile
from bridge.rides import RideLibrary, RideRequestError
from bridge.session import RideSession
from bridge.state import FusedState
from recording import Track
from routes import Route, road_length_m

log = structlog.get_logger(__name__)

# To choose from, for each rider: the best one and the newest.
MAX_LISTED = 100
# If the first one can't be read. More would only take time.
MAX_TRIES = 3


class GhostDesk:
    def __init__(
        self,
        library: RideLibrary,
        state: FusedState,
        session: RideSession,
        *,
        publish: Callable[[str], None],
        clock_ms: Callable[[], int],
        simulated: bool = False,
    ) -> None:
        """`publish` sends a message to every client. Rides of simulated riders are ghosts
        for `simulated` ones only, and the other way round."""
        self._library = library
        self._state = state
        self._session = session
        self._publish = publish
        self._clock_ms = clock_ms
        self._simulated = simulated
        self._listed: tuple[str, str] | None = None  # the road, and the message about it
        self._loaded: tuple[str, str] | None = None  # the ride in progress, and the message
        self._wanted: tuple[str, str, str] | None = None  # ride, rider, choice
        self._tasks: set[asyncio.Task] = set()
        self._newest_list = 0

    # ---- what happens ----------------------------------------------------

    def refresh(self) -> None:
        """Call when the route has changed, or the rides."""
        route = self._state.route
        self._newest_list += 1
        if route is not None:
            self._spawn(self._list(route, self._newest_list))

    def follow(self, rider: Profile | None) -> None:
        """Whoever is riding, at the start and when their settings change."""
        ride_id, route = self._session.ride_id, self._state.route
        if ride_id is None or route is None or rider is None:
            return
        wanted = (ride_id, rider.id, rider.ghost)
        if wanted == self._wanted:
            return
        self._wanted = wanted
        self._spawn(self._load(route, wanted))

    # ---- for the clients -------------------------------------------------

    def envelopes(self) -> list[str]:
        """For a client that connects."""
        route, ride_id = self._state.route, self._session.ride_id
        found = []
        if self._listed and route is not None and self._listed[0] == route.fingerprint:
            found.append(self._listed[1])
        if self._loaded and self._loaded[0] == ride_id:
            found.append(self._loaded[1])
        return found

    # ---- inside ----------------------------------------------------------

    def _spawn(self, work: Coroutine[None, None, None]) -> None:
        task = asyncio.create_task(work, name="ghosts")
        self._tasks.add(task)  # or it might be collected before it is done
        task.add_done_callback(self._done)

    def _done(self, task: asyncio.Task) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (error := task.exception()) is not None:
            log.error("ghost_failed", error=repr(error))

    async def _list(self, route: Route, number: int) -> None:
        payload = await asyncio.to_thread(self._read_list, route)
        if number == self._newest_list:  # nothing has changed meanwhile
            self._listed = (route.fingerprint, payload)
            self._publish(payload)

    async def _load(self, route: Route, wanted: tuple[str, str, str]) -> None:
        ride_id = wanted[0]
        payload = await asyncio.to_thread(self._read_ghost, route, *wanted)
        if wanted != self._wanted or self._session.ride_id != ride_id:
            return
        if payload is None:
            if self._loaded is None or self._loaded[0] != ride_id:
                return  # there was none, and there is none
            payload = self._envelope(
                GhostLoadedMsg, "ghost.loaded", GhostLoadedData(for_ride=ride_id)
            )
        self._loaded = (ride_id, payload)
        self._publish(payload)

    # These run in a thread.

    def _read_list(self, route: Route) -> str:
        rides = self._library.past_rides(route.fingerprint, simulated=self._simulated)
        listed: list[GhostRideData] = []
        for rider in sorted({ride.profile_id for ride in rides}):
            order = best_first([ride for ride in rides if ride.profile_id == rider])
            newest = sorted(order[1:], key=lambda ride: ride.started_at_s, reverse=True)
            for ride in [*order[:1], *newest[: MAX_LISTED - 1]]:
                listed.append(
                    GhostRideData(
                        ride_id=ride.ride_id,
                        profile_id=rider,
                        started_at=_iso(ride),
                        duration_s=round(ride.duration_s, 1),
                        distance_m=ride.distance_m,
                        lap_s=ride.lap_s,
                        best=ride is order[0],
                    )
                )
        data = GhostsListData(route_id=route.id, rides=listed)
        return self._envelope(GhostsListMsg, "ghosts.list", data)

    def _read_ghost(self, route: Route, ride_id: str, rider: str, choice: str) -> str | None:
        if choice == OFF:
            return None
        rides = self._library.past_rides(
            route.fingerprint, simulated=self._simulated, profile_id=rider
        )
        for ride in in_order_of_choice(choice, rides)[:MAX_TRIES]:
            try:
                track = self._library.read_track(ride.ride_id)
            except RideRequestError as e:
                log.warning("ghost_unreadable", ride=ride.ride_id, error=str(e))
                continue
            log.info(
                "ghost_loaded",
                ride=ride.ride_id,
                chosen=choice not in (BEST, OFF) and choice == ride.ride_id,
                duration_s=len(track.distance_m) - 1,
            )
            data = GhostLoadedData(for_ride=ride_id, ghost=_track_data(ride, track, route))
            return self._envelope(GhostLoadedMsg, "ghost.loaded", data)
        return None

    def _envelope(self, cls: type[BaseModel], type_: str, data: BaseModel) -> str:
        return cls(type=type_, v=1, ts=self._clock_ms(), data=data).model_dump_json()


def _track_data(ride: PastRide, track: Track, route: Route) -> GhostTrackData:
    # The same road may have come out a few metres longer since. Over many laps that adds up,
    # and the ghost would be off the line where its lap ended.
    longer = 1.0
    if ride.road != route.fingerprint and (then := road_length_m(ride.road)):
        longer = route.total_distance_m / then
    return GhostTrackData(
        ride_id=ride.ride_id,
        started_at=_iso(ride),
        distance_m=[round(d * longer, 2) for d in track.distance_m],
        cadence_rpm=[round(c) for c in track.cadence_rpm],
        power_w=[round(p) for p in track.power_w],
    )


def _iso(ride: PastRide) -> str:
    return datetime.fromtimestamp(ride.started_at_s).astimezone().isoformat()
