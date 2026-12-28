"""FreeWheel as an app: opened once or twice, quit from its page, forgotten, and what it
says when something is wrong. The packed file itself is tested in `apps/linux/`."""

from __future__ import annotations

import asyncio
import io
import socket
import sys
import threading
from contextlib import asynccontextmanager
from types import SimpleNamespace

import click
import pytest
import websockets
from click.testing import CliRunner

from bridge import app as app_module
from bridge import app_desk, desktop, logind, server
from bridge.app import AppPage, who_listens
from bridge.app_desk import App
from bridge.app_log import LogFile, default_log_path
from bridge.bluetooth_check import NO_ADAPTER, NOT_RUNNING, OFF, _adapters
from bridge.devices import DeviceManager
from bridge.page import Page
from sensors.sim import SimulatedRider
from tests.test_server import _free_port, _msg, _next_of_type, _wait_until_listening

START = _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5})


@pytest.fixture
def page_dir(tmp_path):
    folder = tmp_path / "page"
    folder.mkdir()
    (folder / "index.html").write_text("<html><head></head></html>")
    return folder


@pytest.fixture(autouse=True)
def said(monkeypatch):
    """No browser and no dialog of this computer's."""
    seen = []
    monkeypatch.setattr(desktop, "open_page", lambda address: seen.append(address) or True)
    monkeypatch.setattr(desktop, "tell", lambda *words: seen.append(words) or True)
    return seen


@asynccontextmanager
async def running(tmp_path, page_dir, app: App | None, port=None):
    port = port or _free_port()
    task = asyncio.create_task(
        server._run_bridge(
            [],
            "127.0.0.1",
            port,
            simulated_rider=SimulatedRider(1),
            rides_dir=tmp_path / "rides",
            page=AppPage(
                page_dir,
                "1.2.3",
                open_browser=False,
                closing=app.quitting.is_set if app else lambda: False,
            ),
            app=app,
        )
    )
    await _wait_until_listening(f"ws://127.0.0.1:{port}")
    try:
        yield port, task
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def window(port: int, host: str = "127.0.0.1"):
    return websockets.connect(f"ws://127.0.0.1:{port}", origin=f"http://{host}:{port}")


async def _state(ws) -> dict:
    return (await _next_of_type(ws, "app.state"))["data"]


async def _refusal(ws) -> str:
    error = await _next_of_type(ws, "error", where=lambda d: d["ref_type"] == "app.quit")
    assert error["data"]["code"] == "not_ready"
    return error["data"]["message"]


class TestQuitting:
    async def test_the_page_quits_it(self, tmp_path, page_dir):
        log_file = tmp_path / "x.log"
        async with running(tmp_path, page_dir, App("1.2.3", log_file)) as (port, task):
            async with window(port) as ws, window(port, "localhost") as other:
                state = await _state(ws)
                assert (state["version"], state["log_file"]) == ("1.2.3", str(log_file))
                assert state["closing"] is False
                await _state(other)
                await ws.send(_msg("app.quit", {}))
                assert (await _state(ws))["closing"] is True
                assert (await _state(other))["closing"] is True
            await asyncio.wait_for(task, 5)  # ends by itself, and not with an error

    async def test_a_ride_is_asked_about_and_then_saved(self, tmp_path, page_dir):
        async with running(tmp_path, page_dir, App("1")) as (port, task):
            async with window(port) as ws:
                await ws.send(START)
                await _next_of_type(
                    ws, "telemetry.state", where=lambda d: (d["session_elapsed_s"] or 0) > 0.1
                )
                await ws.send(_msg("app.quit", {}))
                assert "ride" in await _refusal(ws)
                await ws.send(_msg("app.quit", {"end_ride": True}))
                summary = await _next_of_type(ws, "session.summary")
                assert summary["data"]["file_path"].endswith(".fit")
                assert (await _state(ws))["closing"] is True
            await asyncio.wait_for(task, 5)
        assert [p.suffix for p in (tmp_path / "rides").iterdir() if p.suffix != ".json"] == [".fit"]

    async def test_nobody_else_can(self, tmp_path, page_dir):
        """Another page of this computer, such as a dev server, and a program."""
        async with running(tmp_path, page_dir, App("1")) as (port, task):
            for origin in ("http://localhost:5173", f"https://127.0.0.1:{port}", None):
                async with websockets.connect(f"ws://127.0.0.1:{port}", origin=origin) as ws:
                    await ws.send(_msg("app.quit", {"end_ride": True}))
                    assert "own page" in await _refusal(ws)
            assert not task.done()

    async def test_a_bridge_from_a_terminal_is_no_app(self, tmp_path, page_dir):
        async with running(tmp_path, page_dir, None) as (port, _), window(port) as ws:
            await ws.send(_msg("app.quit", {}))
            assert "isn't an app" in await _refusal(ws)


async def test_stops_when_forgotten_but_not_during_a_ride(tmp_path, page_dir, monkeypatch):
    monkeypatch.setattr(app_desk, "CHECK_S", 0.02)
    async with running(tmp_path, page_dir, App("1")) as (port, task):
        async with window(port) as ws:
            # Only now: on Windows it can take seconds until somebody is here.
            monkeypatch.setattr(app_desk, "IDLE_LIMIT_S", 0.3)
            await ws.send(START)
            await _next_of_type(
                ws, "telemetry.state", where=lambda d: d["session_state"] == "riding"
            )
        await asyncio.sleep(0.6)
        assert not task.done()  # the tab is closed, the ride goes on
        async with window(port) as ws:
            await ws.send(_msg("session.stop", {"save": False}))
            await _next_of_type(ws, "session.summary")
            await asyncio.sleep(0.6)
            assert not task.done()  # somebody is looking
        await asyncio.wait_for(task, 5)


async def test_a_shutdown_right_after_quitting_lets_it_finish(monkeypatch):
    """The trainer is being let go of, which takes a moment."""
    stops = []

    @asynccontextmanager
    async def end_of_session(stop):
        stops.append(stop)
        yield

    monkeypatch.setattr(server, "end_of_session", end_of_session)
    app, ending, done = App("1"), asyncio.Event(), []

    async def bridge():
        await app.quitting.wait()
        ending.set()
        await asyncio.sleep(0.05)
        done.append(True)

    task = asyncio.create_task(server._until_signalled(bridge(), app.quitting))
    await asyncio.sleep(0)
    app.quitting.set()
    await asyncio.wait_for(ending.wait(), 5)
    stops[0]("shutting down")
    await asyncio.wait_for(task, 5)
    assert done == [True]


async def test_a_press_on_the_remote_counts_as_somebody():
    now = [0.0]
    desk = app_desk.AppDesk(
        App("1"), 1, lambda: "not_started", clock_ms=lambda: 0, clock=lambda: now[0]
    )
    for _ in range(3):
        now[0] += app_desk.IDLE_LIMIT_S - 1
        desk.remote_pressed()
        desk.stop_if_forgotten()
    assert not desk.quitting.is_set()
    now[0] += app_desk.IDLE_LIMIT_S  # still connected, for all we know
    desk.stop_if_forgotten()
    assert desk.quitting.is_set()


async def test_says_what_is_wrong_with_bluetooth_until_it_isnt(tmp_path, page_dir, monkeypatch):
    monkeypatch.setattr(app_desk, "CHECK_S", 0.02)
    now = [NOT_RUNNING]

    async def check():
        return now[0]

    async with running(tmp_path, page_dir, App("1", check=check)) as (port, _), window(port) as ws:
        found = await _next_of_type(ws, "app.state", where=lambda d: d["problem"] is not None)
        assert found["data"]["problem"]["reason"] == "bluetooth_unavailable"
        now[0] = None
        await _next_of_type(ws, "app.state", where=lambda d: d["problem"] is None)


def test_bluez_says_whether_there_is_an_adapter_that_is_on():
    class Value:
        def __init__(self, value):
            self.value = value

    def adapter(on):
        return {"org.bluez.Adapter1": {"Powered": Value(on)}}

    nothing = {"org.freedesktop.DBus.Introspectable": {}}
    assert _adapters({"/org/bluez": nothing}) == NO_ADAPTER
    assert _adapters({"/org/bluez": nothing, "/hci0": adapter(False)}) == OFF
    assert _adapters({"/hci0": adapter(False), "/hci1": adapter(True)}) is None


class TestStarting:
    def _run(self, page_dir, port, *more):
        command = ["--simulate", "--port", str(port), "--page-dir", str(page_dir), *more]
        return CliRunner().invoke(app_module.run, command, standalone_mode=False)

    @pytest.fixture
    def started(self, monkeypatch):
        calls = []
        monkeypatch.setattr(server.main, "callback", lambda **options: calls.append(options))
        return calls

    def test_the_first_one_listens_before_anything_else(self, page_dir, started):
        port = _free_port()
        result = self._run(page_dir, port)
        assert result.exception is None
        [options] = started
        assert options["listener"].fileno() == -1  # it was open, and is closed afterwards
        assert options["app"].check is None  # nobody needs Bluetooth here
        assert isinstance(options["page"], Page)

    async def test_the_second_one_brings_up_the_page(self, tmp_path, page_dir, started, said):
        async with running(tmp_path, page_dir, App("1")) as (port, _):
            result = await asyncio.to_thread(self._run, page_dir, port)
        assert result.exception is None
        assert started == []
        assert said == [f"http://127.0.0.1:{port}/"]

    async def test_the_second_one_waits_for_the_first_to_close(
        self, tmp_path, page_dir, started, said, monkeypatch
    ):
        """Opened again right after quitting: the page of the old one is of no use."""
        released, closing = asyncio.Event(), DeviceManager.close

        async def slow_close(manager):
            await released.wait()
            await closing(manager)

        monkeypatch.setattr(DeviceManager, "close", slow_close)
        app = App("1")
        async with running(tmp_path, page_dir, app) as (port, task):
            app.quitting.set()
            second = asyncio.create_task(asyncio.to_thread(self._run, page_dir, port))
            await asyncio.sleep(0.5)
            assert not second.done()
            released.set()
            await asyncio.wait_for(task, 5)
            assert (await asyncio.wait_for(second, 5)).exception is None
        assert len(started) == 1
        assert said == []

    def test_one_that_closes_without_an_answer_is_waited_for(self, page_dir, monkeypatch):
        """It took the call just before it ended. That is no other program."""
        asked = []

        def who_listens(port, answer_s):
            asked.append(answer_s)
            return ("closing", "another", "nobody")[min(len(asked), 3) - 1]

        monkeypatch.setattr(app_module, "who_listens", who_listens)
        other = socket.create_server(("127.0.0.1", 0))
        port = other.getsockname()[1]
        threading.Timer(0.5, other.close).start()
        app_module.listen("127.0.0.1", port).close()
        assert asked[:2] == [app_module.ANSWER_S, app_module.CLOSING_ANSWER_S]

    def test_another_program_on_the_port_is_named(self, page_dir, started):
        with socket.create_server(("127.0.0.1", 0)) as other:
            port = other.getsockname()[1]

            def answer():
                connection, _ = other.accept()
                connection.recv(1000)
                connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi")
                connection.close()

            threading.Thread(target=answer, daemon=True).start()
            result = self._run(page_dir, port)
        assert isinstance(result.exception, click.ClickException)
        assert f"port {port}" in result.exception.message
        assert started == []

    def test_a_damaged_file_says_so(self, tmp_path, started):
        result = self._run(tmp_path / "nothing", _free_port())
        assert "download it again" in result.exception.message

    async def test_the_page_is_marked(self, tmp_path, page_dir):
        async with running(tmp_path, page_dir, App("1")) as (port, _):
            assert await asyncio.to_thread(who_listens, port) == "freewheel"
            body = AppPage(page_dir, "1.2.3")._marks
        assert b'name="freewheel-app" content="1.2.3"' in body

    @pytest.mark.parametrize(
        ("error", "title"),
        [
            (click.ClickException("no page"), "can't start"),
            (ValueError("a bug"), "because of an error"),
        ],
    )
    def test_what_goes_wrong_is_shown_with_the_log(self, monkeypatch, tmp_path, said, error, title):
        def fail(**_):
            raise error

        path = tmp_path / "logs" / "freewheel.log"
        monkeypatch.setattr(app_module, "default_log_path", lambda: path)
        monkeypatch.setattr(app_module.run, "main", fail)
        monkeypatch.setattr(server, "_configure_logging", lambda _: None)
        monkeypatch.setattr(sys, "stderr", sys.stderr)
        with pytest.raises(SystemExit):
            app_module.main()
        [(head, text)] = said
        assert title in head
        assert str(error) in text
        assert str(path) in text


class TestLog:
    def test_stays_small_and_keeps_what_came_before(self, tmp_path):
        log = LogFile(tmp_path / "a" / "x.log", max_bytes=100)
        for n in range(100):
            print(f"line {n}", file=log)
        files = {p.name: p.read_text() for p in (tmp_path / "a").iterdir()}
        assert set(files) == {"x.log", "x.log.old"}
        assert files["x.log"].endswith("line 99\n")
        assert all(len(text) < 120 for text in files.values())
        assert LogFile(tmp_path / "a" / "x.log", max_bytes=100)._size == len(files["x.log"])

    def test_outlives_the_terminal(self, tmp_path):
        terminal = io.StringIO()
        log = LogFile(tmp_path / "x.log", terminal)
        print("one", file=log)
        terminal.close()
        print("two \udcff", file=log)
        assert log.path.read_text() == "one\ntwo \\udcff\n"

    def test_each_system_has_its_place(self, tmp_path, monkeypatch):
        monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
        assert default_log_path("linux") == tmp_path / "freewheel" / "freewheel.log"
        monkeypatch.setenv("XDG_STATE_HOME", "not/absolute")
        assert "/.local/state/freewheel" in default_log_path("linux").as_posix()
        assert "Library/Logs" in default_log_path("darwin").as_posix()


def test_programs_get_the_environment_from_before_the_package(monkeypatch):
    monkeypatch.setenv("APPDIR", "/tmp/.mount_x")
    monkeypatch.setenv("PATH", "/usr/bin")
    desktop.forget_the_package()
    assert "APPDIR" not in desktop.os.environ
    assert desktop.os.environ["PATH"] == "/usr/bin"


class TestEndOfSession:
    """logind itself is stood in for in `apps/linux/tests`; here, its bad days."""

    @pytest.fixture
    def watch(self, monkeypatch):
        monkeypatch.setattr(logind, "SESSION_CHECK_S", 0.001)
        monkeypatch.setenv("XDG_SESSION_ID", "2")
        said = []
        watch = logind._Watch(said.append)
        watch.said = said

        async def connect():
            watch._bus = object()

        async def nothing():
            pass

        watch._connect, watch._ask_for_a_moment = connect, nothing
        return watch

    def answers(self, watch, *states, kind="wayland"):
        """An exception is raised, the rest is the state of the session."""
        states, paths = list(states), [TimeoutError(), SimpleNamespace(body=["/s"])]

        def next_of(answers):
            answer = answers.pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def manager(*_):
            return next_of(paths)

        async def get(_, name):
            return kind if name == "Type" else next_of(states)

        watch._manager, watch._property = manager, get
        return states

    async def test_late_and_failed_answers_are_asked_for_again(self, watch):
        failed = logind._Refused(None)
        left = self.answers(watch, "active", TimeoutError(), "active", failed, "closing")
        await asyncio.wait_for(watch.run(), 5)
        assert watch.said == ["logging off"]
        assert left == []

    async def test_what_was_started_over_ssh_stays(self, watch):
        self.answers(watch, "closing", kind="tty")
        await asyncio.wait_for(watch.run(), 5)
        assert watch.said == []
