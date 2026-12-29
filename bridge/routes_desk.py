"""Answers clients about routes (`routes.*`), and switches between them.

`RouteLibrary` knows the files; this class knows the ride. The rule for
switching: only between rides. The road under a ride in progress never changes,
because its recording, its lap and the rider's legs depend on it. Nor does the
land around it, because building another takes the clients seconds.

Files are read in a thread, so the ride and its telemetry go on meanwhile.
Requests are dealt with one after the other: with two clients choosing at once,
the last one to ask wins.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable
from dataclasses import replace

import structlog

from bridge.messages import (
    ErrorCode,
    ErrorData,
    ErrorMsg,
    IncomingMessage,
    RouteInfoData,
    RoutesAddedData,
    RoutesAddedMsg,
    RoutesAddMsg,
    RoutesGetListMsg,
    RoutesListData,
    RoutesListMsg,
    RoutesRemoveMsg,
    RoutesSelectMsg,
    RoutesSetBiomeMsg,
)
from bridge.route_library import RouteLibrary, RouteRequestError
from bridge.session import RideSession
from bridge.state import FusedState
from routes import STANDARD_ROUTE_PATHS, Biome, Route

log = structlog.get_logger(__name__)


class RoutesDesk:
    def __init__(
        self,
        library: RouteLibrary,
        state: FusedState,
        session: RideSession,
        *,
        publish: Callable[[str], None],
        route_envelope: Callable[[Route], str],
        clock_ms: Callable[[], int],
        listed: Callable[[], None] = lambda: None,
    ) -> None:
        """`publish` sends a message to every client. `listed` is called after they have
        got the list of routes."""
        self._library = library
        self._state = state
        self._session = session
        self._publish = publish
        self._route_envelope = route_envelope
        self._clock_ms = clock_ms
        self._listed = listed
        self._routes: list[RouteInfoData] | None = None
        self._lock = asyncio.Lock()

    @property
    def _selected(self) -> str | None:
        return None if self._state.route is None else self._state.route.id

    def list_envelope(self) -> str | None:
        """None until the files have been read for the first time."""
        if self._routes is None:
            return None
        data = RoutesListData(routes=self._routes, selected=self._selected)
        return RoutesListMsg(
            type="routes.list", v=1, ts=self._clock_ms(), data=data
        ).model_dump_json()

    async def open(self) -> None:
        """Read the files and tell whoever is there already."""
        async with self._lock:
            await self._refresh()

    async def handle(self, msg: IncomingMessage, reply: Callable[[str], Awaitable[None]]) -> bool:
        """False if the message is none of ours."""

        async def refuse(reason: str, code: ErrorCode = "not_ready") -> None:
            log.info("routes_request_refused", type=msg.type, reason=reason)
            data = ErrorData(code=code, message=reason, ref_type=msg.type)
            await reply(
                ErrorMsg(type="error", v=1, ts=self._clock_ms(), data=data).model_dump_json()
            )

        if not isinstance(
            msg,
            RoutesGetListMsg | RoutesSelectMsg | RoutesAddMsg | RoutesRemoveMsg | RoutesSetBiomeMsg,
        ):
            return False
        try:
            async with self._lock:
                match msg:
                    case RoutesGetListMsg():
                        await self._refresh()
                    case RoutesSelectMsg():
                        await self._select(msg.data.route_id)
                    case RoutesAddMsg():
                        added = await self._add(msg)
                        await reply(added)
                    case RoutesRemoveMsg():
                        await self._remove(msg.data.route_id)
                    case RoutesSetBiomeMsg():
                        await self._set_biome(msg.data.route_id, msg.data.biome)
                        await self._refresh()
        except RouteRequestError as e:
            await refuse(str(e))
            if not isinstance(msg, RoutesAddMsg):
                # The list the client chose from may be out of date.
                await self.open()
        except OSError as e:
            await refuse(f"Can't change the routes folder: {e.strerror}.", "internal")
        return True

    async def _refresh(self) -> None:
        self._routes = await asyncio.to_thread(self._library.routes)
        self._publish_list()

    def _publish_list(self) -> None:
        payload = self.list_envelope()
        if payload is not None:
            self._publish(payload)
            self._listed()

    async def _select(self, route_id: str | None) -> None:
        self._require_no_ride()
        if route_id != self._selected:
            route = None
            if route_id is not None:
                route = await asyncio.to_thread(self._library.load, route_id)
                self._require_no_ride()  # one may have started meanwhile
            self._switch(route)
        self._library.remember(route_id)
        self._publish_list()

    def _switch(self, route: Route | None) -> None:
        """Without an `await`, so that clients know the new road before the
        first telemetry from it."""
        self._state.change_route(route)
        log.info("route_changed", route=None if route is None else route.name)
        if route is not None:
            self._publish(self._route_envelope(route))

    async def _add(self, msg: RoutesAddMsg) -> str:
        def store() -> tuple[str, bool]:
            try:
                data = base64.b64decode(msg.data.content, validate=True)
            except (binascii.Error, ValueError) as e:
                raise RouteRequestError("The file isn't valid base64.") from e
            return self._library.add(msg.data.file_name, data)

        route_id, already_there = await asyncio.to_thread(store)
        log.info("route_added", route=route_id, already_there=already_there)
        if msg.data.biome is not None:
            try:
                await self._set_biome(route_id, msg.data.biome)
            except (RouteRequestError, OSError) as e:
                # The file is there, which is what counts; the list tells the rest.
                log.warning("landscape_not_set", route=route_id, reason=str(e))
        await self._refresh()
        data = RoutesAddedData(route_id=route_id, already_there=already_there)
        return RoutesAddedMsg(
            type="routes.added", v=1, ts=self._clock_ms(), data=data
        ).model_dump_json()

    async def _set_biome(self, route_id: str, biome: Biome | None) -> None:
        # Not in a thread: the file has been read for the list. From here to the
        # end no ride can start.
        if route_id != self._selected:
            self._library.set_biome(route_id, biome)
            return
        self._require_no_ride()
        shown = self._library.set_biome(route_id, biome)
        route = self._state.route
        if route is not None and route.biome != shown:
            # The same road, so the rider stays where they are.
            self._state.route = replace(route, biome=shown)
            log.info("landscape_changed", route=route.name, landscape=shown)
            self._publish(self._route_envelope(self._state.route))

    async def _remove(self, route_id: str) -> None:
        if route_id != self._selected:
            self._library.remove(route_id)
        else:
            # Back to where everybody starts. Read before anything is deleted,
            # because a ride may start meanwhile.
            self._require_no_ride()
            default = STANDARD_ROUTE_PATHS[0].stem
            route = await asyncio.to_thread(self._library.load, default)
            self._require_no_ride()
            self._library.remove(route_id)
            self._switch(route)
            self._library.remember(default)
        log.info("route_removed", route=route_id)
        await self._refresh()

    def _require_no_ride(self) -> None:
        if self._session.state != "not_started":
            raise RouteRequestError("The route can't change during a ride. Finish the ride first.")
