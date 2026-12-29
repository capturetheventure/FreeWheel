"""Connects the timing of climbs and laps to the ride, the files and the clients.

`EffortTimer` does the timing and `RideLibrary` keeps what comes of it, next to each ride.
There is no file of records: the bests are looked up among the saved rides, so a ride that
is deleted takes its records along.

A simulated rider's rides are marked. They never count among real ones. A bridge that
simulates goes by the marked ones alone, so everything here can be seen and tried there.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Mapping
from dataclasses import replace

import structlog
from pydantic import BaseModel

from bridge.messages import (
    BestLapData,
    EffortData,
    EffortsStateData,
    EffortsStateMsg,
    EffortUnderWayData,
    RecordsListData,
    RecordsListMsg,
)
from bridge.records import (
    Effort,
    EffortTimer,
    RiddenRoad,
    best_lap,
    bests_on,
)
from bridge.rides import RideLibrary, effort_data
from bridge.session import RideOwner, RideSession
from bridge.state import FusedState
from routes import Route

log = structlog.get_logger(__name__)

# How long a result is worth showing, in riding time.
RESULT_S = 20.0


class RecordsDesk:
    def __init__(
        self,
        library: RideLibrary,
        state: FusedState,
        session: RideSession,
        *,
        roads: Callable[[], Mapping[str, str]],
        publish: Callable[[str], None],
        clock_ms: Callable[[], int],
        simulated: bool = False,
        listed: Callable[[], None] = lambda: None,
    ) -> None:
        """`roads` has the fingerprint of every route on offer, by id. `publish` sends a
        message to every client. `listed` is called after they have got the list."""
        self.simulated = simulated
        self._library = library
        self._state = state
        self._session = session
        self._roads = roads
        self._publish = publish
        self._clock_ms = clock_ms
        self._listed = listed
        self._rides: list[RiddenRoad] | None = None  # None: not read yet
        # The ride in progress.
        self._ride_id: str | None = None
        self._route: Route | None = None
        self._timer: EffortTimer | None = None
        self._unsaved = False

    async def open(self) -> None:
        """Read the rides and tell whoever is there already."""
        self._rides = await asyncio.to_thread(self._read)
        self.publish_list()

    # ---- the ride's life -------------------------------------------------

    def ride_started(self, ride_id: str, rider: RideOwner | None) -> None:
        self._ride_id, self._route, self._timer = ride_id, self._state.route, None
        self._unsaved = False
        if self._route is None:
            return
        # Again, as files may have been deleted by hand. Only what is new gets read.
        self._rides = self._read()
        bests = rider and bests_on(self._route, rider.profile_id, self._rides)
        self._timer = EffortTimer(self._route, bests)

    def tick(self, *, wall_s: float | None = None) -> None:
        """Call after every `FusedState.advance`."""
        timer = self._timer
        if timer is None or self._session.state == "not_started":
            return
        if self._state.route is not self._route:
            self._timer = None  # those times were for another road
            return
        if self._session.state == "paused":
            timer.pause()
            return
        ended = timer.tick(
            self._state.ride_time_s,
            self._state.distance_m,
            time.time() if wall_s is None else wall_s,
        )
        for effort in ended:
            log.info(
                "effort_finished",
                name=effort.name,
                time_s=round(effort.time_s, 1),
                counts=effort.counts,
                record=effort.is_record,
            )
        if ended:
            # At once: a crash further on shouldn't cost them.
            self._save()

    def ride_finished(self, *, keep: bool) -> list[EffortData]:
        """The efforts of the ride. Call before the ride's files are settled, and
        `ride_saved` after."""
        timer, self._timer = self._timer, None
        efforts = [] if timer is None else timer.finished
        if keep and self._unsaved:
            self._save(efforts)
        self._ride_id = self._route = None
        # A ride that isn't kept can't have set a record.
        return [effort_data(e if keep else replace(e, is_record=False)) for e in efforts]

    def ride_saved(self) -> None:
        self._rides = self._read()
        self.publish_list()

    # ---- for the clients -------------------------------------------------

    def snapshot(self) -> EffortsStateData:
        timer = self._timer
        if timer is None:
            return EffortsStateData()
        now = self._state.ride_time_s
        bests = timer.bests
        return EffortsStateData(
            under_way=[
                EffortUnderWayData(
                    kind=each.kind,
                    climb=each.climb,
                    name=each.name,
                    lap=each.lap,
                    started_at_s=round(each.started_at_s, 2),
                    behind_s=each.behind_s,
                    paused=each.paused,
                )
                for each in timer.under_way
            ],
            finished=[
                effort_data(effort)
                for effort in timer.finished
                if now - effort.started_at_s - effort.time_s < RESULT_S
            ],
            climb_bests_s=[best and best.time_s for best in bests.climbs] if bests else [],
            lap_best_s=bests.lap.time_s if bests and bests.lap else None,
        )

    def state_envelope(self, data: EffortsStateData) -> str:
        return self._envelope(EffortsStateMsg, "efforts.state", data)

    def list_envelope(self) -> str | None:
        """None until the rides have been read for the first time."""
        if self._rides is None:
            return None
        roads = self._roads()
        riders = sorted({ride.profile_id for ride in self._rides})
        laps = [
            BestLapData(route_id=route_id, profile_id=rider, time_s=best.time_s)
            for route_id, road in roads.items()
            for rider in riders
            if (best := best_lap(road, rider, self._rides))
        ]
        return self._envelope(RecordsListMsg, "records.list", RecordsListData(laps=laps))

    def publish_list(self) -> None:
        if (payload := self.list_envelope()) is not None:
            self._publish(payload)
            self._listed()

    # ---- inside ----------------------------------------------------------

    def _read(self) -> list[RiddenRoad]:
        return self._library.ridden_roads(simulated=self.simulated)

    def _save(self, efforts: list[Effort] | None = None) -> None:
        if efforts is None:
            efforts = self._timer.finished if self._timer else []
        try:
            self._library.keep_efforts(self._ride_id, efforts)
            self._unsaved = False
        except OSError as e:
            self._unsaved = True  # tried again with the next one, and at the end
            log.warning("efforts_not_saved", ride=self._ride_id, error=str(e))

    def _envelope(self, cls: type[BaseModel], type_: str, data: BaseModel) -> str:
        return cls(type=type_, v=1, ts=self._clock_ms(), data=data).model_dump_json()
