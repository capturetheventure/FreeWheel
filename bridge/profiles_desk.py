"""Answers clients about the riders of this installation (`profiles.*`).

Which of them is active is each client's own business, so it isn't known here.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

import structlog

from bridge.messages import (
    ErrorCode,
    ErrorData,
    ErrorMsg,
    IncomingMessage,
    ProfileData,
    ProfilesAddedData,
    ProfilesAddedMsg,
    ProfilesAddMsg,
    ProfilesChangeMsg,
    ProfilesGetListMsg,
    ProfilesListData,
    ProfilesListMsg,
    ProfilesRemoveMsg,
)
from bridge.profile_store import Profile, ProfileRequestError, ProfileStore
from bridge.session import RideSession

log = structlog.get_logger(__name__)


class ProfilesDesk:
    def __init__(
        self,
        store: ProfileStore,
        session: RideSession,
        *,
        ride_as: Callable[[Profile | None], None],
        publish: Callable[[str], None],
        clock_ms: Callable[[], int],
    ) -> None:
        """`ride_as` gets whoever is riding, at the start and when their settings
        change. `publish` sends a message to every client."""
        self._store = store
        self._session = session
        self._ride_as = ride_as
        self._publish = publish
        self._clock_ms = clock_ms

    def rider(self, profile_id: str | None) -> Profile | None:
        """Raises `ProfileRequestError` if there is no such rider."""
        return None if profile_id is None else self._store.find(profile_id)

    def ride_started(self, rider: Profile | None) -> None:
        self._ride_as(rider)

    def list_envelope(self) -> str | None:
        """None if the file can't be read. Clients then do without profiles."""
        try:
            profiles = self._store.profiles()
        except (ProfileRequestError, OSError) as e:
            log.error("profiles_unavailable", error=str(e))
            return None
        shown = [
            ProfileData(**p.model_dump(include=set(ProfileData.model_fields))) for p in profiles
        ]
        return ProfilesListMsg(
            type="profiles.list", v=1, ts=self._clock_ms(), data=ProfilesListData(profiles=shown)
        ).model_dump_json()

    async def handle(self, msg: IncomingMessage, reply: Callable[[str], Awaitable[None]]) -> bool:
        """False if the message is none of ours."""

        async def refuse(reason: str, code: ErrorCode = "not_ready") -> None:
            log.info("profiles_request_refused", type=msg.type, reason=reason)
            data = ErrorData(code=code, message=reason, ref_type=msg.type)
            error = ErrorMsg(type="error", v=1, ts=self._clock_ms(), data=data)
            await reply(error.model_dump_json())

        added: Profile | None = None
        try:
            match msg:
                case ProfilesGetListMsg():
                    self._store.profiles()  # to say why, if that isn't possible
                case ProfilesAddMsg():
                    added = self._store.add(msg.data.model_dump())
                    log.info("profile_added", profile=added.id)
                case ProfilesChangeMsg():
                    settings = msg.data.model_dump(exclude={"profile_id"}, exclude_none=True)
                    self._store.change(msg.data.profile_id, settings)
                    if msg.data.profile_id == self._session.profile_id:
                        self._ride_as(self._store.find(msg.data.profile_id))
                case ProfilesRemoveMsg():
                    if msg.data.profile_id == self._session.profile_id:
                        raise ProfileRequestError("This rider is riding. Finish the ride first.")
                    self._store.remove(msg.data.profile_id)
                    log.info("profile_removed", profile=msg.data.profile_id)
                case _:
                    return False
        except ProfileRequestError as e:
            await refuse(str(e))
        except OSError as e:
            await refuse(f"Can't write the file of the riders: {e.strerror}.", "internal")
        # Also after a refusal: the client may have gone by an old list.
        if (payload := self.list_envelope()) is not None:
            self._publish(payload)
        if added is not None:
            data = ProfilesAddedData(profile_id=added.id)
            await reply(
                ProfilesAddedMsg(
                    type="profiles.added", v=1, ts=self._clock_ms(), data=data
                ).model_dump_json()
            )
        return True
