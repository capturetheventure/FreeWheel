"""The connection to BikeControl, or anything else that speaks OpenBikeControl.

BikeControl runs on the rider's phone, tablet or computer, connects to the
handlebar controller (Zwift Click, Play, Ride and others) and offers its button
presses on the network. It is the TCP *server* and announces itself by mDNS; the
training app looks for it and connects. Compared to BikeControl's other way in,
pretending to be a keyboard, this works from a phone, whatever window has the
focus, and with the browser in the background.

`RemoteLink.run` keeps looking until it finds one, and starts over whenever the
connection ends. It only says which buttons are pressed; `bridge.server` decides
what they do.

There is no authentication in the protocol: whoever announces the service on the
local network can press these buttons. The worst they can do is change gears or
pause the ride. `--remote off` or a fixed address rules that out.
"""

from __future__ import annotations

import asyncio
import socket
from collections.abc import Callable
from dataclasses import dataclass
from importlib.metadata import PackageNotFoundError, version

import structlog

from bridge import mdns
from bridge import openbikecontrol as obc
from bridge.messages import RemoteStateData

log = structlog.get_logger(__name__)

SERVICE_TYPE = "_openbikecontrol._tcp.local"

# The port BikeControl tries first. On the same computer that makes it reachable
# even where a firewall or missing permission keeps mDNS from working.
DEFAULT_PORT = 36867

# What to call it when it was found without mDNS, which would have told its name.
_USUAL_NAME = "BikeControl"

SEARCH_S = 2.5
RETRY_S = 2.5
CONNECT_TIMEOUT_S = 5.0
# On this computer a connection is made at once or not at all. Windows tries again
# for two seconds before it says that nobody is there.
LOCAL_CONNECT_TIMEOUT_S = 0.5


@dataclass(frozen=True)
class RemoteAddress:
    host: str
    port: int = DEFAULT_PORT


class RemoteLink:
    def __init__(
        self,
        address: RemoteAddress | None,
        on_button: Callable[[obc.Button], None],
        on_release: Callable[[obc.Button], None] = lambda _: None,
    ) -> None:
        """`address` None: search this computer and the local network. `on_release` is
        called for the buttons in `openbikecontrol.HELD`, also if the connection ends
        while one is held."""
        self._address = address
        self._on_button = on_button
        self._on_release = on_release
        self._held: set[obc.Button] = set()
        self._name: str | None = None  # None: not connected

    def snapshot(self) -> RemoteStateData:
        if self._name is None:
            return RemoteStateData(state="searching")
        return RemoteStateData(state="connected", name=self._name)

    async def run(self) -> None:
        log.info("remote_searching", address=str(self._address or "local network"))
        while True:
            try:
                await self._connect_once()
            except (OSError, TimeoutError) as e:
                log.debug("remote_unreachable", error=str(e))
            except Exception:
                log.exception("remote_failed")
            await asyncio.sleep(RETRY_S)

    async def _connect_once(self) -> None:
        """Find a remote and stay with it until the connection ends."""
        if self._address is not None:
            await self._stay_connected(self._address, _USUAL_NAME)
            return
        try:
            await self._stay_connected(
                RemoteAddress("127.0.0.1"), _USUAL_NAME, LOCAL_CONNECT_TIMEOUT_S
            )
            return
        except (OSError, TimeoutError):
            pass  # not on this computer
        service = await mdns.find(SERVICE_TYPE, SEARCH_S)
        if service is not None:
            await self._stay_connected(RemoteAddress(service.host, service.port), service.name)

    async def _stay_connected(
        self, address: RemoteAddress, name: str, timeout_s: float = CONNECT_TIMEOUT_S
    ) -> None:
        """Raises if the connection can't be made; returns when it ends."""
        async with asyncio.timeout(timeout_s):
            reader, writer = await asyncio.open_connection(address.host, address.port)
        try:
            _notice_dead_peers(writer.get_extra_info("socket"))
            writer.write(obc.app_info("freewheel", _version()))
            await writer.drain()
            self._name = name
            log.info("remote_connected", name=name, host=address.host, port=address.port)
            while chunk := await reader.read(1024):
                log.debug("remote_data", raw=chunk.hex())
                for message in obc.split_messages(chunk):
                    for button in obc.pressed(message):
                        self._press(button)
                    for button in obc.released(message):
                        self._release(button)
        except OSError as e:
            log.info("remote_connection_lost", error=str(e))
        finally:
            if self._name is not None:
                log.info("remote_disconnected", name=name)
            self._name = None
            for button in tuple(self._held):
                self._release(button)
            writer.close()

    def _press(self, button: obc.Button) -> None:
        log.info("remote_button", button=button)
        if button in obc.HELD:
            self._held.add(button)
        try:
            self._on_button(button)
        except Exception:
            # One button that fails must not take the others with it.
            log.exception("remote_button_failed", button=button)

    def _release(self, button: obc.Button) -> None:
        self._held.discard(button)
        try:
            self._on_release(button)
        except Exception:
            log.exception("remote_button_failed", button=button)


def _notice_dead_peers(sock: socket.socket) -> None:
    """A phone that leaves the Wi-Fi doesn't say goodbye. Without this, the
    connection would look alive forever and never be made again."""
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    # macOS calls the first one TCP_KEEPALIVE.
    idle = getattr(socket, "TCP_KEEPIDLE", None) or getattr(socket, "TCP_KEEPALIVE", None)
    for option, value in (
        (idle, 10),
        (getattr(socket, "TCP_KEEPINTVL", None), 5),
        (getattr(socket, "TCP_KEEPCNT", None), 3),
    ):
        if option is not None:
            sock.setsockopt(socket.IPPROTO_TCP, option, value)


def _version() -> str:
    try:
        return version("freewheel")
    except PackageNotFoundError:
        return "0"
