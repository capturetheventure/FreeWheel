"""The OpenBikeControl bytes, and finding a remote by mDNS."""

from __future__ import annotations

import asyncio
import random
import struct

import pytest

from bridge import mdns
from bridge.openbikecontrol import BUTTONS, app_info, pressed, released, split_messages

TYPE = "_openbikecontrol._tcp.local"


class TestMessages:
    def test_app_info_layout(self):
        raw = app_info("freewheel", "0.0.1")
        assert raw[:2] == b"\x04\x01"
        assert raw[2:12] == b"\x09freewheel"
        assert raw[12:18] == b"\x050.0.1"
        assert raw[18] == len(raw[19:]) == len(BUTTONS)

    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            (b"\x01\x01\x01", ["harder"]),
            (b"\x01\x01\x00", []),  # released
            (b"\x01\x01\x80", []),  # an analog position
            (b"\x01\x02\x01\x10\x01", ["easier", "up"]),
            (b"\x01\x12\x01\x18\x01", ["steer_left"]),  # two IDs for one press
            (b"\x01\x13\x01", ["right"]),
            (b"\x01\x18\x00", []),
            (b"\x01\x24\x01", []),  # screenshot: not ours
            (b"\x02\x55\x01", []),
            (b"", []),
        ],
    )
    def test_pressed(self, raw, expected):
        assert pressed(raw) == expected

    @pytest.mark.parametrize(
        ("raw", "expected"),
        [
            (b"\x01\x18\x00", ["steer_left"]),
            (b"\x01\x12\x00\x19\x00", ["steer_right"]),
            (b"\x01\x18\x01", []),
            (b"\x01\x01\x00", []),  # shifting is over when it is pressed
            (b"\x02\x18\x00", []),
            (b"", []),
        ],
    )
    def test_released(self, raw, expected):
        assert released(raw) == expected

    @pytest.mark.parametrize(
        "messages",
        [
            [b"\x01\x01\x01"],
            [b"\x01\x01\x01", b"\x01\x01\x00"],
            [b"\x01\x14\x01", b"\x01\x14\x00"],
            [b"\x01\x01\x01", b"\x01\x01\x00", b"\x01\x01\x01", b"\x01\x01\x00"],
            [b"\x01\x01\x01\x02\x00"],
            [b"\x02\x64\x01", b"\x01\x01\x01"],
            [b"\x01\x02\x01", b"\x02\xff\x01"],
            # A battery level between two presses is no shift.
            [b"\x01\x18\x01", b"\x02\x12\x01", b"\x01\x14\x01"],
            # Shifting while the camera is being turned.
            [b"\x01\x18\x01", b"\x01\x01\x01", b"\x01\x01\x00", b"\x01\x18\x00"],
        ],
    )
    def test_glued_messages_are_taken_apart(self, messages):
        assert split_messages(b"".join(messages)) == messages

    def test_every_run_of_clicks_counts_right(self):
        """What BikeControl sends: one button per message, press then release."""
        rng = random.Random(3)
        for _ in range(300):
            ids = [rng.choice(list(BUTTONS)) for _ in range(rng.randint(1, 6))]
            chunk = b"".join(bytes([1, i, 1, 1, i, 0]) for i in ids)
            names = [name for m in split_messages(chunk) for name in pressed(m)]
            assert names == [BUTTONS[i] for i in ids]

    def test_nonsense_is_dropped_but_not_what_came_before(self):
        assert split_messages(b"\x01\x01\x01\xff") == [b"\x01\x01\x01"]
        assert split_messages(b"\xff") == []
        assert split_messages(b"\x01") == []


def _name(name: str) -> bytes:
    return b"".join(bytes([len(p)]) + p.encode() for p in name.split(".")) + b"\0"


def _srv_answer(instance: str, port: int, *, ttl: int = 120, flags: int = 0x8400) -> bytes:
    """A PTR record, and an SRV record that points back into it for its name."""
    header = struct.pack("!6H", 0, flags, 0, 1, 0, 1)
    ptr_name = _name(TYPE)
    pointer_to_type = b"\xc0\x0c"
    target = bytes([len(instance)]) + instance.encode() + pointer_to_type
    ptr = ptr_name + struct.pack("!2HIH", 12, 1, ttl, len(target)) + target
    pointer_to_instance = struct.pack("!H", 0xC000 | (12 + len(ptr) - len(target)))
    data = struct.pack("!3H", 0, 0, port) + _name("phone.local")
    srv = pointer_to_instance + struct.pack("!2HIH", 33, 0x8001, ttl, len(data)) + data
    return header + ptr + srv


class TestMdns:
    def test_finds_name_and_port(self):
        answer = _srv_answer("BikeControl", 36867)
        assert mdns.parse_answer(answer, TYPE, "10.0.0.5") == mdns.Service(
            "BikeControl", "10.0.0.5", 36867
        )

    def test_ignores_everything_else(self):
        answer = _srv_answer("BikeControl", 36867)
        assert mdns.parse_answer(answer, "_http._tcp.local", "x") is None
        assert mdns.parse_answer(_srv_answer("Bye", 1, ttl=0), TYPE, "x") is None
        assert mdns.parse_answer(mdns.build_query(TYPE), TYPE, "x") is None

    def test_broken_packets_end_in_an_error_not_a_hang(self):
        answer = _srv_answer("BikeControl", 36867)
        for length in range(len(answer)):
            try:
                mdns.parse_answer(answer[:length], TYPE, "x")
            except (ValueError, IndexError, struct.error):
                pass
        loop = struct.pack("!6H", 0, 0x8400, 0, 1, 0, 0) + b"\xc0\x0c"
        with pytest.raises(ValueError, match="endless"):
            mdns.parse_answer(loop, TYPE, "x")

    async def test_find_asks_and_takes_the_first_answer(self, monkeypatch):
        """A responder on this computer, reached without any multicast."""

        class Responder(asyncio.DatagramProtocol):
            def connection_made(self, transport):
                self.transport = transport

            def datagram_received(self, data, addr):
                assert data == mdns.build_query(TYPE)
                self.transport.sendto(b"garbage", addr)
                self.transport.sendto(_srv_answer("Remote", 4711), addr)

        def no_socket():
            raise OSError("port in use")

        transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
            Responder, local_addr=("127.0.0.1", 0)
        )
        monkeypatch.setattr(mdns, "GROUP", "127.0.0.1")
        monkeypatch.setattr(mdns, "PORT", transport.get_extra_info("sockname")[1])
        monkeypatch.setattr(mdns, "_listening_socket", no_socket)
        try:
            assert await mdns.find(TYPE, 2) == mdns.Service("Remote", "127.0.0.1", 4711)
        finally:
            transport.close()
        assert await mdns.find(TYPE, 0.05) is None
