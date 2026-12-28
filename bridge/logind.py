"""Being told by Linux that the computer shuts down or the user logs out.

A program that is simply ended gets SIGTERM, which `bridge.server` handles. On a
desktop that isn't enough:

- At shutdown everything is ended at once, `bluetoothd` too, and then the trainer
  can't be reached any more. So we ask systemd-logind for a moment before it
  starts. It waits until we are gone, for five seconds at most.
- After logging out, some desktops leave programs running that nobody can see any
  more. So we look whether the session is still there. That goes for all that was
  started from a desktop, also from a terminal and in tmux there: the bridge ends with
  that desktop. Started over SSH or on a text console it stays.

Without logind nothing of this happens, and SIGTERM has to do.
"""

from __future__ import annotations

import asyncio
import os
import sys
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress

import structlog

log = structlog.get_logger(__name__)

SESSION_CHECK_S = 5.0
_ANSWER_S = 3.0

_LOGIND = "org.freedesktop.login1"
_MANAGER = "org.freedesktop.login1.Manager"
_SESSION = "org.freedesktop.login1.Session"
_WATCHED = f"type='signal',sender='{_LOGIND}',interface='{_MANAGER}',member='PrepareForShutdown'"


@asynccontextmanager
async def end_of_session(stop: Callable[[str], object]) -> AsyncIterator[None]:
    """Calls `stop` when the computer shuts down or the user logs out, and holds the
    shutdown off until the block is left. Does nothing on other systems."""
    if sys.platform != "linux":
        yield
        return
    watch = _Watch(stop)
    # In the background: a bus that doesn't answer must not hold up the start.
    task = asyncio.create_task(watch.run(), name="logind")
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        watch.close()


class _Watch:
    def __init__(self, stop: Callable[[str], object]) -> None:
        self._stop = stop
        self._bus = None
        self._lock: int | None = None
        self._session: str | None = None

    async def run(self) -> None:
        """An answer that is late or missing is asked for again: these may be the
        minutes after switching the computer on."""
        name = os.environ.get("XDG_SESSION_ID")
        connected, asked, found = False, False, not name
        while True:
            connected = connected or await self._done(self._connect)
            if connected:
                if self._bus is None:
                    return
                asked = asked or await self._done(self._ask_for_a_moment)
                found = found or await self._done(lambda: self._find_session(name))
                if asked and found:
                    break
            await asyncio.sleep(SESSION_CHECK_S)
        if self._session is not None:
            await self._watch_session(self._session)

    async def _done(self, step: Callable[[], Awaitable[None]]) -> bool:
        """False if it may work later. A clear no is an answer, too: there are as many
        ways to have no logind as distributions."""
        try:
            await step()
        except TimeoutError:
            log.debug("logind_slow")
            return False
        except Exception as e:
            log.debug("logind_unavailable", error=repr(e))
        return True

    def close(self) -> None:
        if self._lock is not None:
            os.close(self._lock)
            self._lock = None
        if self._bus is not None:
            with suppress(Exception):
                self._bus.disconnect()

    async def _connect(self) -> None:
        from dbus_fast import BusType
        from dbus_fast.aio import MessageBus

        async with asyncio.timeout(_ANSWER_S):
            bus = await MessageBus(bus_type=BusType.SYSTEM, negotiate_unix_fd=True).connect()
        bus.add_message_handler(self._on_message)
        self._bus = bus

    async def _ask_for_a_moment(self) -> None:
        dbus = self._call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus")
        await dbus("AddMatch", "s", _WATCHED)
        why = "Set the trainer flat and save the ride"
        answer = await self._manager("Inhibit", "ssss", "shutdown", "FreeWheel", why, "delay")
        self._lock = answer.unix_fds[answer.body[0]]

    def _on_message(self, message) -> None:
        if message.member == "PrepareForShutdown" and message.body == [True]:
            self._stop("shutting down")

    async def _find_session(self, name: str) -> None:
        """Only that of someone sitting at this computer: what is started over SSH is
        often meant to stay."""
        path = (await self._manager("GetSession", "s", name)).body[0]
        if await self._property(path, "Type") in ("x11", "wayland", "mir"):
            self._session = path

    async def _watch_session(self, path: str) -> None:
        while True:
            try:
                # "closing": the user has left, but something of theirs still runs.
                if await self._property(path, "State") in (None, "closing"):
                    break
            except Exception as e:  # not knowing isn't having left
                log.debug("session_unknown", error=repr(e))
            await asyncio.sleep(SESSION_CHECK_S)
        self._stop("logging off")

    async def _property(self, session: str, name: str) -> str | None:
        """None if there is no such session any more."""
        from dbus_fast import ErrorType

        try:
            get = self._call(_LOGIND, session, "org.freedesktop.DBus.Properties")
            return (await get("Get", "ss", _SESSION, name)).body[0].value
        except _Refused as e:
            if e.name in (ErrorType.UNKNOWN_OBJECT.value, f"{_LOGIND}.NoSuchSession"):
                return None
            raise

    async def _manager(self, member: str, signature: str, *body: str):
        return await self._call(_LOGIND, "/org/freedesktop/login1", _MANAGER)(
            member, signature, *body
        )

    def _call(self, destination: str, path: str, interface: str):
        from dbus_fast import Message, MessageType

        async def call(member: str, signature: str, *body: str):
            message = Message(
                destination=destination,
                path=path,
                interface=interface,
                member=member,
                signature=signature,
                body=list(body),
            )
            async with asyncio.timeout(_ANSWER_S):
                answer = await self._bus.call(message)
            if answer is None or answer.message_type is MessageType.ERROR:
                raise _Refused(answer)
            return answer

        return call


class _Refused(Exception):
    def __init__(self, answer) -> None:
        self.name = answer and answer.error_name
        super().__init__(self.name, answer and answer.body)
