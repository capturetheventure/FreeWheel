"""Finds a service on the local network by multicast DNS (RFC 6762, RFC 6763).

Only what `bridge.remote` needs: ask who offers one type of service, and take
the first answer. The address is the one the answer came from, which is by
definition one that reaches us, so address records aren't needed.
"""

from __future__ import annotations

import asyncio
import socket
import struct
from dataclasses import dataclass

import structlog

log = structlog.get_logger(__name__)

GROUP = "224.0.0.251"
PORT = 5353

_PTR = 12
_SRV = 33
_IN = 1


@dataclass(frozen=True)
class Service:
    name: str  # the instance, e.g. "BikeControl"
    host: str
    port: int


async def find(service_type: str, timeout_s: float) -> Service | None:
    """The first instance of e.g. "_http._tcp.local" to answer, or None."""
    loop = asyncio.get_running_loop()
    found: asyncio.Future[Service] = loop.create_future()
    transports: list[asyncio.DatagramTransport] = []
    try:
        for open_socket in (_asking_socket, _listening_socket):
            try:
                sock = open_socket()
            except OSError as e:
                log.debug("mdns_socket_unavailable", kind=open_socket.__name__, error=str(e))
                continue
            transport, _ = await loop.create_datagram_endpoint(
                lambda: _Listener(service_type, found), sock=sock
            )
            transports.append(transport)
        async with asyncio.timeout(timeout_s):
            while True:
                for transport in transports:
                    transport.sendto(build_query(service_type), (GROUP, PORT))
                # Datagrams get lost; ask again while waiting.
                done, _ = await asyncio.wait([found], timeout=1)
                if done:
                    return found.result()
    except TimeoutError:
        return None
    finally:
        for transport in transports:
            transport.close()


# Two sockets, because responders differ. A proper one answers a question from
# an ordinary port directly (RFC 6762, 6.7); a simple one only ever answers to
# the whole group, which takes a socket on the mDNS port to hear.


def _asking_socket() -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setblocking(False)
    sock.bind(("", 0))
    return sock


def _listening_socket() -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setblocking(False)
        # The operating system's own mDNS service has the port open too.
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, "SO_REUSEPORT"):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        sock.bind(("", PORT))
        membership = socket.inet_aton(GROUP) + socket.inet_aton("0.0.0.0")
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, membership)
    except OSError:
        sock.close()
        raise
    return sock


class _Listener(asyncio.DatagramProtocol):
    def __init__(self, service_type: str, found: asyncio.Future[Service]) -> None:
        self._service_type = service_type
        self._found = found

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        try:
            service = parse_answer(data, self._service_type, addr[0])
        except (ValueError, IndexError, struct.error):
            return  # other people's broken packets are none of our business
        if service is not None and not self._found.done():
            self._found.set_result(service)

    def error_received(self, exc: Exception) -> None:
        log.debug("mdns_error", error=str(exc))  # e.g. no network at the moment


# ---------------------------------------------------------------------------
# DNS messages
# ---------------------------------------------------------------------------


def build_query(service_type: str) -> bytes:
    header = struct.pack("!6H", 0, 0, 1, 0, 0, 0)  # one question
    return header + _encode_name(service_type) + struct.pack("!2H", _PTR, _IN)


def parse_answer(packet: bytes, service_type: str, sender: str) -> Service | None:
    """The instance of `service_type` this packet tells the port of, if any."""
    _id, flags, questions, *counts = struct.unpack_from("!6H", packet)
    if not flags & 0x8000:
        return None  # a question, perhaps our own
    suffix = "." + service_type.lower()
    pos = 12
    for _ in range(questions):
        _, pos = _read_name(packet, pos)
        pos += 4
    for _ in range(sum(counts)):
        name, pos = _read_name(packet, pos)
        type_, _class, ttl, length = struct.unpack_from("!2HIH", packet, pos)
        pos += 10
        # TTL 0 is a goodbye: the service is shutting down.
        if type_ == _SRV and ttl > 0 and name.lower().endswith(suffix):
            _priority, _weight, port = struct.unpack_from("!3H", packet, pos)
            return Service(name[: -len(suffix)], sender, port)
        pos += length
    return None


def _encode_name(name: str) -> bytes:
    labels = [label.encode() for label in name.split(".")]
    return b"".join(bytes([len(label)]) + label for label in labels) + b"\0"


def _read_name(packet: bytes, pos: int) -> tuple[str, int]:
    """The name at `pos`, and where the data after it starts."""
    labels: list[str] = []
    after: int | None = None
    for _ in range(128):  # a pointer can point at itself
        length = packet[pos]
        if length >= 0xC0:  # the rest of the name is elsewhere in the packet
            if after is None:
                after = pos + 2
            pos = (length & 0x3F) << 8 | packet[pos + 1]
        elif length == 0:
            return ".".join(labels), pos + 1 if after is None else after
        else:
            labels.append(packet[pos + 1 : pos + 1 + length].decode("utf-8", "replace"))
            pos += 1 + length
    raise ValueError("endless name")
