"""Answers clients about past rides and their pictures.

`RidesDesk` stands between the `rides.*` messages and `RideLibrary`, the
folder. No failure gets out of here into the loops that drive the ride.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable

import structlog
from pydantic import BaseModel

from bridge.messages import (
    ErrorCode,
    ErrorData,
    ErrorMsg,
    IncomingMessage,
    RideFileData,
    RidesAddScreenshotMsg,
    RideScreenshotData,
    RidesFileMsg,
    RidesGetFileMsg,
    RidesGetListMsg,
    RidesGetScreenshotMsg,
    RidesListData,
    RidesListMsg,
    RidesScreenshotMsg,
    RidesSetLabelMsg,
    RidesUpdatedMsg,
    WorkoutResultData,
)
from bridge.profile_store import Profile, ProfileRequestError
from bridge.rides import RideLibrary, RideRequestError
from bridge.session import RideOwner
from routes import Route

log = structlog.get_logger(__name__)


class RidesDesk:
    def __init__(
        self,
        library: RideLibrary,
        *,
        publish: Callable[[str], None],
        clock_ms: Callable[[], int],
        find_rider: Callable[[str | None], Profile | None] = lambda _id: None,
    ) -> None:
        """`publish` sends a message to every client. `find_rider` knows the
        profiles, and raises `ProfileRequestError` for one it doesn't."""
        self._library = library
        self._find_rider = find_rider
        self._publish = publish
        self._clock_ms = clock_ms

    # ---- the ride's life -------------------------------------------------

    def ride_started(
        self,
        ride_id: str,
        label: str | None,
        route: Route | None,
        workout: WorkoutResultData | None = None,
        rider: RideOwner | None = None,
        *,
        simulated: bool = False,
    ) -> None:
        self._library.begin(ride_id, label, route, workout, rider, simulated=simulated)

    def ride_finished(
        self,
        ride_id: str,
        *,
        saved: bool,
        keep: bool,
        workout: WorkoutResultData | None = None,
    ) -> None:
        """`keep` without `saved`: saving failed and will be tried again."""
        self._library.finish(ride_id, keep=keep, workout=workout)
        if saved:
            self._publish_ride(ride_id)

    # ---- messages --------------------------------------------------------

    async def handle(self, msg: IncomingMessage, reply: Callable[[str], Awaitable[None]]) -> bool:
        """False if the message is none of ours."""

        async def refuse(reason: str, code: ErrorCode = "not_ready") -> None:
            log.info("rides_request_refused", type=msg.type, reason=reason)
            data = ErrorData(code=code, message=reason, ref_type=msg.type)
            await reply(self._envelope(ErrorMsg, "error", data))

        try:
            match msg:
                case RidesGetListMsg():
                    limit, before, of = msg.data.limit, msg.data.before, msg.data.profile_id
                    rides, more = await asyncio.to_thread(
                        self._library.newest, limit, before, self._find_rider(of)
                    )
                    data = RidesListData(rides=rides, has_more=more, before=before, profile_id=of)
                    await reply(self._envelope(RidesListMsg, "rides.list", data))
                case RidesGetScreenshotMsg():
                    image = self._library.read_screenshot(msg.data.ride_id, msg.data.moment)
                    data = RideScreenshotData(
                        ride_id=msg.data.ride_id,
                        moment=msg.data.moment,
                        image=base64.b64encode(image).decode(),
                    )
                    await reply(self._envelope(RidesScreenshotMsg, "rides.screenshot", data))
                case RidesGetFileMsg():
                    content = await asyncio.to_thread(self._library.read_fit, msg.data.ride_id)
                    data = RideFileData(
                        ride_id=msg.data.ride_id,
                        file_name=f"{msg.data.ride_id}.fit",
                        content=base64.b64encode(content).decode(),
                    )
                    await reply(self._envelope(RidesFileMsg, "rides.file", data))
                case RidesSetLabelMsg():
                    self._library.set_label(msg.data.ride_id, msg.data.label)
                    self._publish_ride(msg.data.ride_id)
                case RidesAddScreenshotMsg():
                    self._add_screenshot(msg)
                case _:
                    return False
        except (RideRequestError, ProfileRequestError) as e:
            await refuse(str(e))
        except OSError as e:
            await refuse(f"Can't write to the disk: {e.strerror}.", "internal")
        return True

    def _add_screenshot(self, msg: RidesAddScreenshotMsg) -> None:
        try:
            image = base64.b64decode(msg.data.image, validate=True)
        except (binascii.Error, ValueError) as e:
            raise RideRequestError("The picture isn't valid base64.") from e
        path = self._library.add_screenshot(msg.data.ride_id, msg.data.moment, image)
        log.info("screenshot_saved", file=str(path), kib=len(image) // 1024)
        self._publish_ride(msg.data.ride_id)  # does nothing before the ride is saved

    # ---- inside ----------------------------------------------------------

    def _publish_ride(self, ride_id: str) -> None:
        try:
            ride = self._library.get(ride_id)
        except RideRequestError:
            return  # not saved yet, or deleted by hand
        self._publish(self._envelope(RidesUpdatedMsg, "rides.updated", ride))

    def _envelope(self, cls: type[BaseModel], type_: str, data: BaseModel) -> str:
        return cls(type=type_, v=1, ts=self._clock_ms(), data=data).model_dump_json()
