"""Answers clients about workouts (`workouts.*`), and takes the ride through the
chosen one.

`WorkoutLibrary` knows the files and `WorkoutPlayer` the workout under way; this
class connects them with the ride, the trainer and the recording. A workout can
be chosen only between rides, for the same reasons as a route.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Awaitable, Callable

import structlog

from bridge.messages import (
    ErrorCode,
    ErrorData,
    ErrorMsg,
    IncomingMessage,
    WorkoutResultData,
    WorkoutsAddedData,
    WorkoutsAddedMsg,
    WorkoutsAddMsg,
    WorkoutsGetListMsg,
    WorkoutsLeaveMsg,
    WorkoutsListData,
    WorkoutsListMsg,
    WorkoutsRemoveMsg,
    WorkoutsSelectMsg,
    WorkoutsSkipMsg,
    WorkoutStateData,
    WorkoutStateMsg,
)
from bridge.session import RideSession
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from bridge.workout_library import WorkoutLibrary, WorkoutRequestError, describe
from bridge.workout_player import WorkoutPlayer
from workouts import Workout

log = structlog.get_logger(__name__)

SETS_THE_POWER = "The workout sets the power. Leave the workout to do that yourself."


class WorkoutsDesk:
    def __init__(
        self,
        library: WorkoutLibrary,
        state: FusedState,
        session: RideSession,
        trainer: TrainerDriver,
        *,
        publish: Callable[[str], None],
        clock_ms: Callable[[], int],
    ) -> None:
        """`publish` sends a message to every client."""
        self._library = library
        self._state = state
        self._session = session
        self._trainer = trainer
        self._publish = publish
        self._clock_ms = clock_ms
        self._player = WorkoutPlayer()
        self._workouts: list[Workout] | None = None
        self._lock = asyncio.Lock()

    # ---- the ride's life -------------------------------------------------

    @property
    def running(self) -> bool:
        return self._player.running

    @property
    def has_target(self) -> bool:
        """Whether it says what to pedal right now, unlike in a free part."""
        return self._player.running and self._player.target_w is not None

    def why_not_start(self, ftp_w: int | None) -> str | None:
        """What keeps a ride with the chosen workout from starting, if anything."""
        if self._player.workout is not None and ftp_w is None:
            return "The workout needs your FTP. Enter it, or ride without a workout."
        return None

    def ride_started(self, ftp_w: int | None) -> WorkoutResultData | None:
        """Returns what to note down in case the ride's end is missed."""
        if self._player.workout is None or ftp_w is None:
            return None
        self._player.start(ftp_w)
        self._drive()
        log.info("workout_started", workout=self._player.workout.id, ftp_w=ftp_w)
        return self._player.result()

    def tick(self) -> None:
        """Call after every `RideSession.tick`, so that the second just recorded
        still belongs to the segment it was ridden in."""
        elapsed_s = self._session.elapsed_s
        if not self._player.running or elapsed_s is None:
            return
        if self._player.advance(elapsed_s, self._state.snapshot(0)["power_w"]):
            self._session.next_lap()
        self._drive()

    def shift(self, steps: int) -> bool:
        """False if shifting is a matter of gears right now."""
        shifted = self._player.shift(steps)
        if shifted:
            self._drive()
        return shifted

    def ride_finished(self) -> WorkoutResultData | None:
        """What came of the workout. The next ride has none until one is chosen."""
        result = self._player.result()
        if result is not None:
            self._player.choose(None)
        self._drive()
        return result

    def _drive(self) -> None:
        self._trainer.hold_for_workout(self._player.target_w, self._report_refusal)

    def _report_refusal(self, reason: str) -> None:
        message = f"The trainer doesn't take the workout's target, so hold it yourself. {reason}"
        self._publish(self._error(message, "not_ready", "control.set_resistance"))

    # ---- what clients are told -------------------------------------------

    def snapshot(self) -> WorkoutStateData:
        """With targets as the trainer in use can hold them."""
        data = self._player.snapshot()
        return data.model_copy(
            update={
                "target_w": self._trainer.limited(data.target_w),
                "next_target_w": self._trainer.limited(data.next_target_w),
            }
        )

    def state_envelope(self, data: WorkoutStateData) -> str:
        return WorkoutStateMsg(
            type="workout.state", v=1, ts=self._clock_ms(), data=data
        ).model_dump_json()

    def list_envelope(self) -> str | None:
        """None until the files have been read for the first time."""
        if self._workouts is None:
            return None
        workouts = self._workouts
        chosen = self._player.workout
        if chosen is not None and all(w.id != chosen.id for w in workouts):
            # Its file has been deleted by hand. It can be ridden all the same.
            workouts = [*workouts, chosen]
        data = WorkoutsListData(workouts=[describe(w) for w in workouts])
        return WorkoutsListMsg(
            type="workouts.list", v=1, ts=self._clock_ms(), data=data
        ).model_dump_json()

    async def open(self) -> None:
        """Read the files and tell whoever is there already."""
        async with self._lock:
            await self._refresh()

    # ---- messages --------------------------------------------------------

    async def handle(self, msg: IncomingMessage, reply: Callable[[str], Awaitable[None]]) -> bool:
        """False if the message is none of ours."""

        async def refuse(reason: str, code: ErrorCode = "not_ready") -> None:
            log.info("workouts_request_refused", type=msg.type, reason=reason)
            await reply(self._error(reason, code, msg.type))

        if isinstance(msg, WorkoutsSkipMsg):
            if self._player.skip(msg.data.segment):
                self._session.next_lap()
                self._drive()
            return True
        if isinstance(msg, WorkoutsLeaveMsg):
            if self._player.leave():
                log.info("workout_left")
                self._session.next_lap()
                self._drive()
            return True

        if not isinstance(
            msg, WorkoutsGetListMsg | WorkoutsSelectMsg | WorkoutsAddMsg | WorkoutsRemoveMsg
        ):
            return False
        try:
            async with self._lock:
                match msg:
                    case WorkoutsGetListMsg():
                        await self._refresh()
                    case WorkoutsSelectMsg():
                        await self._select(msg.data.workout_id)
                    case WorkoutsAddMsg():
                        await reply(await self._add(msg))
                    case WorkoutsRemoveMsg():
                        await self._remove(msg.data.workout_id)
        except WorkoutRequestError as e:
            await refuse(str(e))
            if not isinstance(msg, WorkoutsAddMsg):
                # The list the client chose from may be out of date.
                await self.open()
        except OSError as e:
            await refuse(f"Can't change the workouts folder: {e.strerror}.", "internal")
        return True

    async def _refresh(self) -> None:
        self._workouts = await asyncio.to_thread(self._library.workouts)
        payload = self.list_envelope()
        if payload is not None:
            self._publish(payload)

    async def _select(self, workout_id: str | None) -> None:
        self._require_no_ride()
        if workout_id is None:
            self._player.choose(None)
            return
        if self._workouts is None:
            await self._refresh()
            self._require_no_ride()  # one may have started meanwhile
        workout = next((w for w in self._workouts or [] if w.id == workout_id), None)
        if workout is None:
            raise WorkoutRequestError("This workout isn't there any more.")
        self._player.choose(workout)
        log.info("workout_chosen", workout=workout_id)

    async def _add(self, msg: WorkoutsAddMsg) -> str:
        def store() -> tuple[str, bool]:
            try:
                data = base64.b64decode(msg.data.content, validate=True)
            except (binascii.Error, ValueError) as e:
                raise WorkoutRequestError("The file isn't valid base64.") from e
            return self._library.add(msg.data.file_name, data)

        workout_id, already_there = await asyncio.to_thread(store)
        log.info("workout_added", workout=workout_id, already_there=already_there)
        await self._refresh()
        data = WorkoutsAddedData(workout_id=workout_id, already_there=already_there)
        return WorkoutsAddedMsg(
            type="workouts.added", v=1, ts=self._clock_ms(), data=data
        ).model_dump_json()

    async def _remove(self, workout_id: str) -> None:
        chosen = self._player.workout
        if chosen is not None and chosen.id == workout_id:
            self._require_no_ride()
            self._library.remove(workout_id)
            self._player.choose(None)
        else:
            self._library.remove(workout_id)
        log.info("workout_removed", workout=workout_id)
        await self._refresh()

    def _require_no_ride(self) -> None:
        if self._session.state != "not_started":
            raise WorkoutRequestError(
                "The workout can't change during a ride. Finish the ride first."
            )

    def _error(self, message: str, code: ErrorCode, ref_type: str) -> str:
        data = ErrorData(code=code, message=message, ref_type=ref_type)
        return ErrorMsg(type="error", v=1, ts=self._clock_ms(), data=data).model_dump_json()
