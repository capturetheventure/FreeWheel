"""A remote, from its TCP connection to what the clients see.

`FakeBikeControl` is the server side as BikeControl's source describes it. It
has not been compared with the real app.
"""

from __future__ import annotations

import asyncio
import json

import pytest
import websockets
from click.testing import CliRunner

from bridge import mdns, server
from bridge import remote as remote_module
from bridge.messages import parse_any
from bridge.openbikecontrol import BUTTONS, app_info
from bridge.remote import RemoteAddress
from sensors import sim
from sensors.sim import SimulatedRider
from tests.test_server import _free_port, _msg, _next_of_type, _wait_until_listening

UP, SELECT, PAUSE, RESUME, MODE = 0x10, 0x14, 0x33, 0x34, 0x38
SHIFT_UP, SHIFT_DOWN = 0x01, 0x02
STEER_LEFT, STEER_RIGHT = 0x18, 0x19


class FakeBikeControl:
    def __init__(self) -> None:
        self.port = _free_port()
        self.app_infos: list[bytes] = []
        self._writers: list[asyncio.StreamWriter] = []
        self._server: asyncio.Server | None = None

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", self.port)

    async def stop(self) -> None:
        self._server.close()
        for writer in self._writers:
            writer.close()
        self._writers.clear()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.app_infos.append(await reader.read(1024))
        self._writers.append(writer)

    def click(self, button: int, times: int = 1) -> None:
        for _ in range(times):
            self.press(button)
            self.press(button, 0)

    def press(self, button: int, state: int = 1) -> None:
        self._writers[-1].write(bytes([1, button, state]))


@pytest.fixture
async def bike_control(monkeypatch):
    monkeypatch.setattr(remote_module, "RETRY_S", 0.02)
    fake = FakeBikeControl()
    await fake.start()
    yield fake
    await fake.stop()


@pytest.fixture
async def ws(bike_control, monkeypatch, tmp_path):
    """A client of a bridge that is connected to the remote and to a simulated
    trainer."""
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    port = _free_port()
    task = asyncio.create_task(
        server._run_bridge(
            [],
            "127.0.0.1",
            port,
            simulated_rider=SimulatedRider(seed=1, warmup_s=0),
            rides_dir=tmp_path / "rides",
            remote=RemoteAddress("127.0.0.1", bike_control.port),
        )
    )
    url = f"ws://127.0.0.1:{port}"
    await _wait_until_listening(url)
    async with websockets.connect(url) as ws:
        ws.url = url
        ready = {"remote.state": False, "trainer.state": False}
        async with asyncio.timeout(5):
            while not all(ready.values()):  # in whichever order they come
                msg = json.loads(await ws.recv())
                if msg["type"] in ready:
                    data = msg["data"]
                    ready[msg["type"]] = data.get("state") == "connected" or data.get(
                        "controllable", False
                    )
        yield ws
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def _start_ride(ws) -> None:
    await ws.send(_msg("session.start", {"rider_mass_kg": 78, "bike_mass_kg": 8.5}))
    await _next_of_type(ws, "telemetry.state", where=lambda d: d["session_state"] == "riding")


async def test_introduces_itself_in_one_message(bike_control, ws):
    assert bike_control.app_infos == [app_info("freewheel", remote_module._version())]


async def test_every_click_shifts_once(bike_control, ws):
    await _start_ride(ws)
    bike_control.click(SHIFT_UP, times=5)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 17)
    bike_control.click(SHIFT_DOWN, times=2)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 15)


async def test_mode_and_target(bike_control, ws):
    await _start_ride(ws)
    bike_control.click(MODE)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["erg_watts"] == 150)
    bike_control.click(SHIFT_UP)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["erg_watts"] == 155)
    bike_control.click(MODE)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "sim")


async def test_pause_toggles_and_resume_does_not(bike_control, ws):
    async def state(name: str) -> None:
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["session_state"] == name)

    bike_control.click(PAUSE)  # no ride: nothing happens, and nothing breaks
    await ws.send(_msg("session.start", {"rider_mass_kg": 78, "bike_mass_kg": 8.5}))
    await state("riding")
    bike_control.click(PAUSE)
    await state("paused")
    bike_control.click(PAUSE)
    await state("riding")
    bike_control.click(RESUME)
    bike_control.click(PAUSE)
    await state("paused")
    bike_control.click(RESUME)
    await state("riding")


async def test_screen_buttons_go_to_every_client(bike_control, ws):
    async with websockets.connect(ws.url) as other:
        await _next_of_type(other, "remote.state")
        for id_ in (UP, SELECT):
            bike_control.click(id_)
            for client in (ws, other):
                msg = await _next_of_type(client, "remote.button")
                assert parse_any(msg).data.button == BUTTONS[id_]


async def test_steering_says_when_it_is_let_go(bike_control, ws):
    async def steered() -> tuple[str, bool]:
        data = parse_any(await _next_of_type(ws, "remote.button")).data
        return data.button, data.pressed

    bike_control.press(STEER_LEFT)
    assert await steered() == ("steer_left", True)
    bike_control.press(STEER_LEFT, 0)
    assert await steered() == ("steer_left", False)
    # A remote that is gone holds nothing any more.
    bike_control.press(STEER_RIGHT)
    assert await steered() == ("steer_right", True)
    await bike_control.stop()
    assert await steered() == ("steer_right", False)


async def test_comes_back_after_a_restart(bike_control, ws):
    await _start_ride(ws)
    await bike_control.stop()
    await _next_of_type(ws, "remote.state", where=lambda d: d["state"] == "searching")
    await bike_control.start()
    await _next_of_type(ws, "remote.state", where=lambda d: d["state"] == "connected")
    bike_control.click(SHIFT_UP)
    await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 13)


async def test_searches_the_network_if_it_is_not_on_this_computer(bike_control, monkeypatch):
    async def find(service_type: str, _timeout_s: float) -> mdns.Service:
        assert service_type == "_openbikecontrol._tcp.local"
        return mdns.Service("Phone", "127.0.0.1", bike_control.port)

    async def connect(host: str, port: int, connect=asyncio.open_connection):
        if port == _CLOSED_PORT:
            await asyncio.sleep(2)  # as on Windows, before it gives up
        return await connect(host, port)

    monkeypatch.setattr(mdns, "find", find)
    monkeypatch.setattr(asyncio, "open_connection", connect)
    # Whatever really runs on this computer is none of the test's business.
    monkeypatch.setattr(remote_module.RemoteAddress, "__init__", _elsewhere)
    pressed: list[str] = []
    link = remote_module.RemoteLink(None, pressed.append)
    task = asyncio.create_task(link.run())
    try:
        async with asyncio.timeout(2):
            while True:
                if link.snapshot().state == "connected":
                    break
                await asyncio.sleep(0.005)
            assert link.snapshot().name == "Phone"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


_CLOSED_PORT = 1


def _elsewhere(self, host: str, port: int = _CLOSED_PORT) -> None:
    object.__setattr__(self, "host", host)
    object.__setattr__(self, "port", port)


class TestOption:
    @pytest.fixture
    def run(self, monkeypatch):
        started: list = []

        async def fake_run_bridge(*_args, remote, **_kwargs) -> None:
            started.append(remote)

        monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
        monkeypatch.setattr(server, "_configure_logging", lambda _verbose: None)

        def invoke(*args: str):
            result = CliRunner().invoke(server.main, list(args))
            return result, started[-1] if started else None

        return invoke

    @pytest.mark.parametrize(
        ("args", "expected"),
        [
            ([], "auto"),
            (["--simulate"], "off"),
            (["--simulate", "--remote", "auto"], "auto"),
            (["--remote", "off"], "off"),
            (["--remote", "192.168.1.7"], RemoteAddress("192.168.1.7", 36867)),
            (["--remote", "phone.local:4000"], RemoteAddress("phone.local", 4000)),
            (["--remote", "[::1]:4000"], RemoteAddress("::1", 4000)),
        ],
    )
    def test_values(self, run, args, expected):
        result, remote = run(*args)
        assert result.exit_code == 0, result.output
        assert remote == expected

    @pytest.mark.parametrize("value", ["", ":4000", "phone:", "phone:99999", "phone:x"])
    def test_nonsense_is_refused(self, run, value):
        result, _ = run("--remote", value)
        assert result.exit_code == 2
