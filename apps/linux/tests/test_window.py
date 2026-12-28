"""The app's small window as it really is: with GTK, on a virtual screen with a window
manager. What it says and when is tested without a screen in `tests/test_app_window.py`."""

from __future__ import annotations

import os
import signal
import subprocess
import time
from pathlib import Path

import pytest
from conftest import FLAT, HERE, OUT, Window, wait_for
from test_app import SIMULATED, ride_the_stand_in

SHOTS = OUT.parent / "screenshots"
SMALL = "^freewheel$"


class Screen:
    """With another program on it, which somebody is using."""

    def __init__(self, display: str = ":79") -> None:
        self.env = {"DISPLAY": display}
        self._tools = {"PATH": os.environ["PATH"], "HOME": "/tmp", **self.env}
        self._started = [self._start("Xvfb", display, "-screen", "0", "1000x640x24")]
        wait_for(Path(f"/tmp/.X11-unix/X{display[1:]}").exists)
        self._started.append(self._start("openbox"))
        wait_for(lambda: self._does("wmctrl", "-m").returncode == 0)
        self._started.append(self._start("xterm", "-class", "Other", "-geometry", "60x12+20+20"))
        self.other = wait_for(lambda: self.find("^other$"))
        wait_for(lambda: self.active == self.other)

    def _start(self, *command: str) -> subprocess.Popen:
        return subprocess.Popen(command, env=self._tools)

    def _does(self, *command: str) -> subprocess.CompletedProcess:
        return subprocess.run(command, env=self._tools, capture_output=True, text=True, timeout=20)

    def find(self, name: str) -> str | None:
        found = self._does("xdotool", "search", "--onlyvisible", "--class", name).stdout.split()
        return found[0] if found else None

    @property
    def small(self) -> str:
        return wait_for(lambda: self.find(SMALL))

    @property
    def active(self) -> str:
        return self._does("xdotool", "getactivewindow").stdout.strip()

    def close_small(self) -> None:
        """As with the cross in its title bar."""
        self._does("wmctrl", "-i", "-c", self.small)

    def keys(self, *keys: str) -> None:
        self._does("xdotool", "windowactivate", "--sync", self.small, "key", *keys)

    def width(self) -> int:
        shell = self._does("xdotool", "getwindowgeometry", "--shell", self.small).stdout
        return int(dict(line.split("=") for line in shell.split())["WIDTH"])

    def shoot(self, name: str) -> None:
        """And makes sure that there is something in the window."""
        time.sleep(1)
        SHOTS.mkdir(parents=True, exist_ok=True)
        self._does("import", "-window", "root", str(SHOTS / f"window-{name}.png"))
        file = SHOTS / f"window-{name}-only.png"
        self._does("import", "-window", self.small, str(file))
        colours = self._does("identify", "-format", "%k", str(file)).stdout
        file.unlink()
        assert int(colours) > 20, name  # smooth letters have many shades

    def end(self) -> None:
        for process in reversed(self._started):
            process.kill()
            process.wait()


@pytest.fixture
def screen():
    screen = Screen()
    yield screen
    screen.end()


def small_ones(app) -> list[int]:
    """Its process."""
    found = []
    for folder in Path("/proc").glob("[0-9]*"):
        try:
            words = (folder / "cmdline").read_bytes().split(b"\0")
            if b"bridge.window_gtk" in words and str(app.home) in (folder / "environ").read_text():
                found.append(int(folder.name))
        except OSError:
            continue
    return found


def test_comes_up_and_leaves_the_focus_alone(start, screen):
    began = time.monotonic()
    app = start(HERE, *SIMULATED, env=screen.env).ready()
    ready = time.monotonic()
    wait_for(lambda: "window_shown" in app.log)
    print(f"WINDOW: app after {ready - began:.2f} s, window {time.monotonic() - ready:.2f} s later")
    [pid] = small_ones(app)
    memory = Path(f"/proc/{pid}/smaps_rollup").read_text().split("Pss:")[1].split("kB")[0]
    print(f"WINDOW: {int(memory) // 1024} MB")
    time.sleep(1)
    assert screen.active == screen.other
    screen.shoot("1-alone")
    with Window() as window:
        window.ride(2)
        window.send("session.pause")
        time.sleep(2)
        assert screen.active == screen.other
        screen.shoot("2-during-a-ride")
        window.send("app.quit", {"end_ride": True})
    assert app.ended() == 0
    wait_for(lambda: not screen.find(SMALL))
    assert small_ones(app) == []


def test_closing_it_quits(start, screen):
    app = start(HERE, *SIMULATED, env=screen.env).ready()
    assert screen.small
    screen.close_small()
    assert app.ended() == 0
    assert "button=close" in app.log
    assert not screen.find(SMALL)


def test_closing_it_during_a_ride_asks_first(start, bus, screen):
    """With the keyboard, which goes to the safe answer first."""
    bus.bluez()
    app = start(HERE, "--no-open", env={**bus.env, **screen.env}).ready()
    with Window() as window:
        ride_the_stand_in(window, bus)
    screen.close_small()
    wait_for(lambda: "button=close" in app.log)
    screen.shoot("3-asks-about-the-ride")
    screen.keys("Return")
    wait_for(lambda: "button=keep" in app.log)
    with Window() as window:
        window.next("telemetry.state", lambda d: d["session_state"] == "riding")
    screen.close_small()
    time.sleep(2)  # an answer within the first moment doesn't count
    screen.keys("Tab", "Return")
    assert app.ended() == 0
    assert "button=save" in app.log
    assert ".fit" in app.rides
    assert bus.events("written")[-1]["raw"] == FLAT
    assert bus.events("disconnected")


@pytest.mark.parametrize("number", [signal.SIGKILL, signal.SIGSTOP], ids=["killed", "frozen"])
def test_the_ride_does_not_need_it(start, bus, screen, number):
    bus.bluez()
    app = start(HERE, "--no-open", env={**bus.env, **screen.env}).ready()
    wait_for(lambda: "window_shown" in app.log)
    [pid] = small_ones(app)
    os.kill(pid, number)
    with Window() as window:
        ride_the_stand_in(window, bus)
        window.send("app.quit", {"end_ride": True})
        window.next("app.state", lambda d: d["closing"])
    assert app.ended(10) == 0
    assert bus.events("written")[-1]["raw"] == FLAT
    assert ".fit" in app.rides
    assert small_ones(app) == []


def test_goes_with_an_app_that_is_killed(start, screen):
    app = start(HERE, *SIMULATED, env=screen.env).ready()
    assert screen.small
    app.signal(signal.SIGKILL)
    wait_for(lambda: not screen.find(SMALL), 10)


def test_quits_two_minutes_after_the_tab_unless_somebody_opens_it(start, screen, desktop):
    app = start(HERE, *SIMULATED, env={**desktop.env, **screen.env}).ready()
    with Window():
        time.sleep(1)
    time.sleep(8)
    screen.shoot("4-will-quit")
    screen.keys("Return")  # Open
    wait_for(lambda: "http://127.0.0.1" in desktop("xdg-open"))
    screen.shoot("5-goes-on")
    with Window():
        time.sleep(1)
    left = time.monotonic()
    assert app.ended(135) == 0
    assert time.monotonic() - left > 110
    assert "nobody has been here" in app.log


def test_is_sharp_at_double_scale(start, screen):
    app = start(HERE, *SIMULATED, env={**screen.env, "GDK_SCALE": "2"}).ready()
    assert screen.width() > 600  # drawn twice as large, not blown up afterwards
    screen.shoot("6-double-scale")
    app.signal(signal.SIGTERM)
    assert app.ended() == 0


def test_on_wayland(start, tmp_path):
    """Without any X. Weston stands in for the desktops."""
    folder = tmp_path / "run"
    folder.mkdir(mode=0o700)
    env = {"XDG_RUNTIME_DIR": str(folder), "WAYLAND_DISPLAY": "wayland-9"}
    tools = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "XDG_RUNTIME_DIR": str(folder)}
    command = ["weston", "--backend=headless", "--renderer=pixman", "--socket=wayland-9"]
    command += ["--debug", "--idle-time=0", "--width=1000", "--height=640"]
    weston = subprocess.Popen(command, env=tools)
    try:
        wait_for((folder / "wayland-9").exists)
        app = start(HERE, *SIMULATED, env=env).ready()
        wait_for(lambda: "window_shown" in app.log or "window_failed" in app.log)
        assert "window_failed" not in app.log
        time.sleep(3)
        # A picture is nice to have. How Weston takes one differs between its versions.
        pictures = tmp_path / "pictures"
        pictures.mkdir()
        tools |= {"WAYLAND_DISPLAY": "wayland-9", "XDG_PICTURES_DIR": str(pictures)}
        said = subprocess.run(
            ["weston-screenshooter"], env=tools, cwd=pictures, capture_output=True, timeout=30
        )
        print("SCREENSHOT:", said)
        SHOTS.mkdir(parents=True, exist_ok=True)
        for file in pictures.glob("*.png"):
            (SHOTS / "window-7-wayland.png").write_bytes(file.read_bytes())
        with Window() as window:
            window.ride(1)
            window.send("app.quit", {"end_ride": True})
        assert app.ended() == 0
    finally:
        weston.kill()
        weston.wait()
