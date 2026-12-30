"""The app's small window, and when the app quits by itself. The window here is a stand-in
that speaks like the real one, which needs Linux: that is tested in `apps/linux/`."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time

import pytest

from bridge import app as app_module
from bridge import app_desk, app_window, desktop, window_gtk
from bridge.app import AppPage
from bridge.app_desk import App, AppDesk
from bridge.app_window import AppWindow, WindowView
from bridge.devices import DeviceManager
from bridge.state import FusedState
from bridge.window_mac import MacWindow
from tests.app_helpers import START, running, state_of, window
from tests.test_server import _msg, _next_of_type

pytestmark = pytest.mark.usefixtures("said")

MINUTE = 60.0

_tell = desktop.tell  # the real one: `said` takes its place

# Writes down what it is sent, and says what it finds in the file `press`.
STAND_IN = """
import os, sys, threading, time
from pathlib import Path
folder = Path(sys.argv[1])
(folder / "pid").write_text(str(os.getpid()))
def listen():
    for line in sys.stdin:
        with (folder / "seen").open("a") as seen:
            seen.write(line)
    os._exit(0)
threading.Thread(target=listen, daemon=True).start()
print("shown", flush=True)
while True:
    time.sleep(0.01)
    if (folder / "press").exists():
        word = (folder / "press").read_text()
        (folder / "press").unlink()
        if word == "crash":
            os._exit(1)
        print(word, flush=True)
"""


async def until(true) -> None:
    async with asyncio.timeout(10):
        while not true():  # noqa: ASYNC110
            await asyncio.sleep(0.02)


class StandIn:
    def __init__(self, folder):
        folder.mkdir()
        self.folder = folder
        self.window = AppWindow([sys.executable, "-c", STAND_IN, str(folder)])

    @property
    def seen(self) -> list[dict]:
        path = self.folder / "seen"
        return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []

    async def says(self, text: str) -> dict:
        await until(lambda: self.seen and text in self.seen[-1]["text"])
        return self.seen[-1]

    def press(self, word: str) -> None:
        (self.folder / "new").write_text(word)
        (self.folder / "new").rename(self.folder / "press")


@pytest.fixture
def small(tmp_path, monkeypatch):
    monkeypatch.setattr(app_desk, "LOOK_S", 0.02)
    return StandIn(tmp_path / "small")


async def _start_ride(ws) -> None:
    await ws.send(START)
    await _next_of_type(ws, "telemetry.state", where=lambda d: (d["session_elapsed_s"] or 0) > 0.1)


def _names(view: dict) -> list[str]:
    return [name for name, _ in view["buttons"]]


def _rides(tmp_path) -> list[str]:
    return [p.suffix for p in (tmp_path / "rides").iterdir() if p.suffix != ".json"]


class TestWindow:
    @pytest.mark.parametrize("word", ["quit", "close"])
    async def test_quits_like_the_page_does(self, tmp_path, page_dir, small, word):
        async with running(tmp_path, page_dir, App("1", window=small.window)) as (port, task):
            async with window(port) as ws:
                assert _names(await small.says("is running")) == ["open", "quit"]
                small.press(word)
                await _next_of_type(ws, "app.state", where=lambda d: d["closing"])
            await asyncio.wait_for(task, 5)
        assert small.window._process.returncode is not None  # gone with the app

    async def test_asks_about_a_ride_and_goes_on(self, tmp_path, page_dir, small):
        async with running(tmp_path, page_dir, App("1", window=small.window)) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                await small.says("A ride is on")
                small.press("close")
                assert _names(await small.says("Save it and quit?")) == ["keep", "save"]
                small.press("keep")
                assert _names(await small.says("FreeWheel is running. A ride")) == ["open", "quit"]
                small.press("quit")
                await small.says("Save it and quit?")
                await asyncio.sleep(app_desk.READ_WITHIN_S)
                assert not task.done()
                small.press("save")
                summary = await _next_of_type(ws, "session.summary")
                assert summary["data"]["file_path"].endswith(".fit")
            await asyncio.wait_for(task, 5)
        assert _rides(tmp_path) == [".fit"]

    async def test_a_question_goes_away_with_the_ride(self, tmp_path, page_dir, small):
        async with running(tmp_path, page_dir, App("1", window=small.window)) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                small.press("close")
                await small.says("Save it and quit?")
                await ws.send(_msg("session.stop", {"save": True}))
                assert (await small.says("is running"))["text"] == "FreeWheel is running."
                assert not task.done()

    async def test_opens_the_page(self, tmp_path, page_dir, small):
        opened = []
        app = App("1", window=small.window, open_page=lambda: opened.append(True))
        async with running(tmp_path, page_dir, app):
            await small.says("is running")
            small.press("open")
            await until(lambda: opened)

    async def test_stays_until_the_trainer_is_let_go_of(
        self,
        tmp_path,
        page_dir,
        small,
        monkeypatch,
    ):
        released, closing = asyncio.Event(), DeviceManager.close

        async def slow_close(manager):
            await released.wait()
            await closing(manager)

        monkeypatch.setattr(DeviceManager, "close", slow_close)
        app = App("1", window=small.window)
        async with running(tmp_path, page_dir, app) as (_, task):
            await small.says("is running")
            app.quitting.set()  # for whatever reason
            assert _names(await small.says("is closing")) == []
            assert small.window._process.returncode is None
            released.set()
            await asyncio.wait_for(task, 5)
        assert small.window._process.returncode is not None

    async def test_one_that_dies_changes_nothing(self, tmp_path, page_dir, small):
        async with running(tmp_path, page_dir, App("1", window=small.window)) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                await small.says("A ride is on")
                small.press("crash")
                await until(lambda: small.window._process.returncode is not None)
                await ws.send(_msg("session.pause", {}))
                await _next_of_type(
                    ws, "telemetry.state", where=lambda d: d["session_state"] == "paused"
                )
                assert not task.done()
                await ws.send(_msg("app.quit", {"end_ride": True}))
                await _next_of_type(ws, "app.state", where=lambda d: d["closing"])
            await asyncio.wait_for(task, 5)
        assert _rides(tmp_path) == [".fit"]

    @pytest.mark.parametrize(
        "command",
        [
            ["/nowhere/at/all"],
            [sys.executable, "-c", "print('failed: no display')"],
            [sys.executable, "-c", "print('x' * 1_000_000, flush=True); input(); input()"],
            [sys.executable, "-c", "import time; time.sleep(60)"],
        ],
        ids=["missing", "no display", "babbling", "frozen"],
    )
    async def test_the_app_does_without(self, tmp_path, page_dir, command):
        app = App("1", window=AppWindow(command))
        async with running(tmp_path, page_dir, app) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                await ws.send(_msg("app.quit", {"end_ride": True}))
                await _next_of_type(ws, "session.summary")
            await asyncio.wait_for(task, 5)
        assert app.window.settled.is_set()

    @pytest.mark.parametrize("line", ["", "open", "nonsense"])
    async def test_one_that_never_stops_talking_holds_nothing_up(self, line):
        code = f"import sys\nwhile True: sys.stdout.write({line + chr(10)!r} * 10_000)"
        small, heard = AppWindow([sys.executable, "-c", code]), []
        task = asyncio.create_task(small.run(heard.append))
        await until(lambda: heard)
        worst, end = 0.0, time.monotonic() + 1
        while (began := time.monotonic()) < end:
            await asyncio.sleep(0.005)
            worst = max(worst, time.monotonic() - began)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert worst < 0.3
        assert len(heard) < 40
        assert small._process.returncode is not None

    @pytest.mark.parametrize("second", ["page", "window", "signal"])
    @pytest.mark.parametrize("first", ["page", "window", "signal"])
    async def test_two_ways_at_once_end_it_once(
        self, tmp_path, page_dir, small, monkeypatch, first, second
    ):
        monkeypatch.setattr(app_desk, "READ_WITHIN_S", 0.0)
        closed, closing = [], DeviceManager.close

        async def close(manager):
            closed.append(True)
            await asyncio.sleep(0.3)  # the trainer takes its time
            await closing(manager)

        monkeypatch.setattr(DeviceManager, "close", close)
        app = App("1", window=small.window)
        async with running(tmp_path, page_dir, app) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                small.press("quit")
                await small.says("Save it and quit?")
                for way in (first, second):
                    if way == "page":
                        await ws.send(_msg("app.quit", {"end_ride": True}))
                    elif way == "window":
                        small.press("save")
                    else:
                        app.quitting.set()  # as `server._until_signalled` does
                    await until(app.quitting.is_set)
                await _next_of_type(ws, "session.summary")
            await asyncio.wait_for(task, 5)
        assert _rides(tmp_path) == [".fit"]
        assert closed == [True]

    async def test_a_frozen_one_is_taken_away(self, monkeypatch):
        monkeypatch.setattr(app_window, "MAX_WAITING_BYTES", 1000)
        small = AppWindow([sys.executable, "-c", "import time; time.sleep(60)"])
        task = asyncio.create_task(small.run(lambda word: None))
        async with asyncio.timeout(20):
            n = 0
            while not task.done():
                n += 1
                began = time.monotonic()
                small.show(WindowView(f"{n} " + "x" * 5000))
                assert time.monotonic() - began < 0.5
                await asyncio.sleep(0.001)


class TestNobodyThere:
    """What the desk decides, by a clock of its own."""

    @pytest.fixture
    def desk(self):
        class Shown:
            view = None

            def show(self, view):
                self.view = view

        class Page:
            def __init__(self, origin):
                self.request = type("Request", (), {"headers": {"Origin": origin}})

        class Desk(AppDesk):
            now, ride_is, legs = 0.0, "not_started", False

            def __init__(self):
                self.shown = Shown()
                super().__init__(
                    App("1", window=self.shown),
                    1,
                    lambda: self.ride_is,
                    lambda: self.legs,
                    clock_ms=lambda: 0,
                    clock=lambda: self.now,
                )

            def after(self, minutes):
                """Whether it still runs then."""
                until = self.now + minutes * MINUTE
                while self.now < until:
                    self.now = min(self.now + 5, until)
                    self.look()
                return not self.quitting.is_set()

            @property
            def text(self):
                return self.shown.view.text

        desk = Desk()
        # Of another origin, so that nothing is sent to it.
        desk.page = Page("https://example.org")
        desk.program = Page(None)
        return desk

    def test_two_minutes_after_the_last_page(self, desk):
        desk.welcome(desk.page)
        assert desk.after(60)
        assert desk.text == "FreeWheel is running."
        desk.leave(desk.page)
        desk.look()
        assert desk.text == "FreeWheel is running."  # it may only be loaded again
        assert desk.after(0.5)
        assert desk.text == "No page is open. FreeWheel quits in 2 minutes."
        assert desk.after(1)
        assert desk.text == "No page is open. FreeWheel quits in a minute."
        assert not desk.after(0.5)
        assert desk.text == "FreeWheel is closing."

    def test_a_page_that_is_loaded_again_is_no_absence(self, desk):
        for _ in range(5):
            desk.welcome(desk.page)
            assert desk.after(1)
            desk.leave(desk.page)
            assert desk.after(1.5)

    def test_the_first_page_has_ten_minutes(self, desk):
        assert desk.after(9.9)
        assert not desk.after(0.1)

    def test_a_program_is_no_page(self, desk):
        desk.welcome(desk.program)
        assert not desk.after(10)

    def test_open_stops_it(self, desk):
        """And the browser may be slow again."""
        desk.welcome(desk.page)
        desk.leave(desk.page)
        assert desk.after(1.9)
        desk.window_says("open")
        assert desk.text == "FreeWheel is running."
        assert desk.after(9.9)
        desk.welcome(desk.page)
        desk.leave(desk.page)
        assert not desk.after(2)

    def test_a_double_click_opens_one_page(self, desk):
        opened = []
        object.__setattr__(desk._app, "open_page", lambda: opened.append(True))
        desk.window_says("open")
        desk.now += 0.2
        desk.window_says("open")
        assert opened == [True]
        desk.now += 5
        desk.window_says("open")
        assert opened == [True, True]

    def test_a_double_click_on_quit_ends_no_ride(self, desk):
        """*Save ride and quit* comes up right under the pointer."""
        desk.welcome(desk.page)
        desk.ride_is = "riding"
        desk.window_says("quit")
        desk.now += 0.2
        desk.window_says("save")
        assert not desk.quitting.is_set()
        assert desk.text == "A ride is on. Save it and quit?"
        desk.now += 1
        desk.window_says("save")
        assert desk.quitting.is_set()

    def test_only_an_answer_to_the_question_ends_a_ride(self, desk):
        desk.welcome(desk.page)
        desk.ride_is = "riding"
        desk.window_says("save")
        assert not desk.quitting.is_set()
        assert desk.text == "A ride is on. Save it and quit?"
        desk.window_says("keep")
        desk.now += 5
        desk.window_says("save")
        assert not desk.quitting.is_set()

    def test_a_question_at_the_last_moment_can_still_be_answered(self, desk):
        desk.ride_is = "paused"
        assert desk.after(14.9)
        desk.window_says("close")
        assert desk.after(14.9)
        assert not desk.after(0.1)

    def test_a_press_on_the_remote_counts_as_somebody(self, desk):
        desk.welcome(desk.page)
        desk.leave(desk.page)
        for _ in range(3):
            assert desk.after(1.9)
            desk.remote_pressed()
        assert not desk.after(2)  # still connected, for all we know

    def test_a_ride_goes_on_as_long_as_somebody_pedals(self, desk):
        desk.welcome(desk.page)
        desk.ride_is = "riding"
        desk.leave(desk.page)
        desk.legs = True
        assert desk.after(180)
        assert desk.text == "FreeWheel is running. A ride is on."
        desk.legs, desk.ride_is = False, "paused"
        assert desk.after(14)
        assert desk.text == "Nobody is riding. FreeWheel saves the ride and quits in a minute."
        desk.legs = True
        assert desk.after(1)
        desk.legs = False
        assert desk.after(14)
        desk.remote_pressed()
        assert desk.after(14.9)
        assert not desk.after(0.1)

    def test_a_ride_with_a_page_open_is_not_forgotten(self, desk):
        desk.welcome(desk.page)
        desk.ride_is = "paused"
        assert desk.after(600)

    def test_a_ride_started_by_the_last_page_ends_with_its_own_two_minutes(self, desk):
        desk.welcome(desk.page)
        desk.ride_is, desk.legs = "riding", True
        desk.leave(desk.page)
        assert desk.after(30)
        desk.ride_is = "not_started"
        assert desk.after(1.9)
        assert not desk.after(0.2)


async def test_a_forgotten_ride_is_saved(tmp_path, page_dir, monkeypatch):
    monkeypatch.setattr(app_desk, "LOOK_S", 0.02)
    monkeypatch.setattr(app_desk, "RIDE_FORGOTTEN_S", 0.5)
    legs = [100.0, 90.0]
    monkeypatch.setattr(FusedState, "effort", lambda *_: tuple(legs))
    async with running(tmp_path, page_dir, App("1")) as (port, task):
        async with window(port) as ws:
            await _start_ride(ws)
        await asyncio.sleep(1)
        assert not task.done()  # the tab is closed, the ride goes on
        legs[:] = [0.0, 0.0]
        await asyncio.wait_for(task, 5)
    assert _rides(tmp_path) == [".fit"]


async def test_a_bridge_from_a_terminal_forgets_nothing(tmp_path, page_dir, monkeypatch):
    for limit in ("PAGE_GONE_S", "PAGE_COMES_S", "RIDE_FORGOTTEN_S", "LOOK_S"):
        monkeypatch.setattr(app_desk, limit, 0.01)
    monkeypatch.setattr(FusedState, "effort", lambda *_: (0.0, 0.0))
    async with running(tmp_path, page_dir, None) as (port, task):
        async with window(port) as ws:
            await _start_ride(ws)
        await asyncio.sleep(0.5)
        assert not task.done()


async def test_loading_the_page_counts_as_somebody(tmp_path, page_dir):
    """By a browser that hasn't connected yet, or by a second start."""
    asked = []
    original = AppDesk.page_asked_for
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(AppDesk, "page_asked_for", lambda d: asked.append(1) or original(d))
        async with running(tmp_path, page_dir, App("1")) as (port, _):
            assert await asyncio.to_thread(app_module.who_listens, port) == "freewheel"
            assert asked == [1]
            async with window(port) as ws:
                await state_of(ws)
            assert asked == [1]


class TestBeforeThePage:
    def _announce(self, page_dir, small):
        AppPage(page_dir, "1", window=small).announce(1)

    def test_the_page_comes_after_the_window(self, page_dir, said):
        small = AppWindow([])
        self._announce(page_dir, small)
        time.sleep(0.2)
        assert said == []
        small.settled.set()
        for _ in range(100):
            if said:
                break
            time.sleep(0.02)
        assert said == ["http://127.0.0.1:1/"]

    def test_but_not_for_ever(self, page_dir, said, monkeypatch):
        monkeypatch.setattr(app_module, "WINDOW_FIRST_S", 0.05)
        self._announce(page_dir, AppWindow([]))
        for _ in range(100):
            if said:
                break
            time.sleep(0.02)
        assert said == ["http://127.0.0.1:1/"]


class TestDesktop:
    def test_only_with_a_display(self, monkeypatch):
        monkeypatch.setattr(desktop.sys, "platform", "linux")
        monkeypatch.delenv("DISPLAY", raising=False)
        monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
        assert desktop.window() is None
        monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
        monkeypatch.setenv("XDG_ACTIVATION_TOKEN", "for the browser")
        small = desktop.window()
        assert "bridge.window_gtk" in small._command
        assert "XDG_ACTIVATION_TOKEN" not in small._env
        assert small._env["WAYLAND_DISPLAY"] == "wayland-0"


@pytest.mark.skipif(sys.platform == "win32", reason="macOS and Linux have such pipes")
class TestMac:
    """There the app holds the window and has started the bridge. Its side of the pipes is
    played here; the real one is tested in `apps/macos/tests`."""

    @pytest.fixture
    def pipes(self):
        class Pipes:
            def __init__(self):
                heard_from, self.press = os.pipe()
                self.see, said_to = os.pipe()
                self.ends = {heard_from, self.press, self.see, said_to}
                self.window = MacWindow(heard_from, said_to)

            def says(self, word):
                os.write(self.press, word.encode() + b"\n")

            def seen(self):
                return [json.loads(x) for x in os.read(self.see, 65536).splitlines()]

            def close(self, end):
                self.ends.remove(end)
                os.close(end)

        pipes = Pipes()
        yield pipes
        for end in pipes.ends:
            os.close(end)

    async def test_quits_like_the_page_does(self, tmp_path, page_dir, pipes):
        async with running(tmp_path, page_dir, App("1", window=pipes.window)) as (_, task):
            pipes.says("shown")
            await until(pipes.window.settled.is_set)
            pipes.says("quit")
            await asyncio.wait_for(task, 5)
        texts = [view["text"] for view in pipes.seen()]
        assert texts == ["FreeWheel is running.", "FreeWheel is closing."]

    async def test_without_it_the_app_ends(self, tmp_path, page_dir, pipes):
        async with running(tmp_path, page_dir, App("1", window=pipes.window)) as (_, task):
            pipes.close(pipes.press)
            await asyncio.wait_for(task, 5)

    async def test_without_it_a_ride_goes_on(self, tmp_path, page_dir, pipes):
        async with running(tmp_path, page_dir, App("1", window=pipes.window)) as (port, task):
            async with window(port) as ws:
                await _start_ride(ws)
                pipes.close(pipes.press)
                pipes.close(pipes.see)
                await until(pipes.window.settled.is_set)
                await _next_of_type(ws, "telemetry.state")
                assert not task.done()
                await ws.send(_msg("app.quit", {"end_ride": True}))
                await _next_of_type(ws, "session.summary")
            await asyncio.wait_for(task, 5)
        assert _rides(tmp_path) == [".fit"]

    def test_a_frozen_one_holds_nothing_up(self, pipes):
        began = time.monotonic()
        for n in range(100):
            pipes.window.show(WindowView(f"{n} " + "x" * 5000))
        assert time.monotonic() - began < 1
        assert pipes.window.tell("Too late", "for a dialog") is False

    def test_what_others_print_spoils_no_line(self):
        script = """
import asyncio, os
from bridge.app_window import WindowView
from bridge.window_mac import MacWindow

async def main():
    window = MacWindow()
    window.show(WindowView("before"))
    task = asyncio.create_task(window.run(print))
    await asyncio.sleep(0.1)
    print("a library", end="", flush=True)
    os.write(1, b"and another")
    window.show(WindowView("after"))
    task.cancel()

asyncio.run(main())
"""
        # With an open input: its end is that of the app.
        process = subprocess.Popen(
            [sys.executable, "-c", script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        with process:
            said, errors = process.stdout.read(), process.stderr.read()
        assert [json.loads(line)["text"] for line in said.splitlines()] == ["before", "after"]
        assert b"a library" in errors
        assert b"and another" in errors

    def test_a_dialog_is_shown_by_the_app(self, pipes, monkeypatch):
        monkeypatch.setattr(desktop.sys, "platform", "darwin")
        monkeypatch.setattr(desktop, "_mac_window", None)
        assert _tell("Title", "text") is False  # started from a terminal
        monkeypatch.setattr(desktop, "_mac_window", pipes.window)
        assert desktop.window() is pipes.window
        assert _tell("Title", "Läuft\nnicht") is True
        assert pipes.seen() == [{"alert": ["Title", "Läuft\nnicht"]}]


class TestGtkCalls:
    """That it calls GTK in the right order. Whether GTK agrees shows only on Linux."""

    @pytest.fixture
    def lib(self):
        class Library:
            def __init__(self):
                self.calls, self.last = [], 0

            def __getattr__(self, name):
                table = {**window_gtk._GTK, **window_gtk._ATK, **window_gtk._GLIB}
                takes, gives = {**table, **window_gtk._GOBJECT}[name]  # it is declared

                def call(*values):
                    assert len(values) == len(takes), name
                    self.calls.append((name, *values))
                    if name == "g_idle_add":
                        values[0](None)
                    self.last += 1
                    return self.last if gives is not None else None

                return call

            def named(self, name):
                return [values for called, *values in self.calls if called == name]

        return Library()

    def test_shows_what_it_is_told_and_says_what_is_pressed(self, lib, capsys):
        shown = window_gtk.Window(lib, None)
        assert lib.named("gtk_window_set_focus_on_map") == [[shown._window, 0]]
        shown.show({"text": "Läuft", "buttons": [["open", "Open"], ["quit", "Quit"]]})
        assert lib.named("gtk_label_set_text") == [[shown._label, "Läuft".encode()]]
        assert lib.named("gtk_button_new_with_label") == [[b"Open"], [b"Quit"]]
        shown.show({"text": "Still", "buttons": [["open", "Open"], ["quit", "Quit"]]})
        assert len(lib.named("gtk_button_new_with_label")) == 2  # the focus stays where it is
        shown._click(None, 2)
        assert shown._close(None, None, None) == 1
        shown.show({"text": "Bye", "buttons": []})
        assert len(lib.named("gtk_widget_destroy")) == 2
        assert capsys.readouterr().out == "quit\nclose\n"

    def test_says_so_without_gtk(self, monkeypatch, capsys):
        monkeypatch.setitem(window_gtk._GTK, "no_such_function", ([], None))
        with pytest.raises(SystemExit):
            window_gtk.main()
        assert capsys.readouterr().out.startswith("failed: ")
