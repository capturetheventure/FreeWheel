"""The small window, the Dock and the end of a session, in a copy of the app that does what
it is told (driver/main.swift). What the window says and when is tested in
`tests/test_app_window.py`."""

from __future__ import annotations

import subprocess
import time

import pytest
from conftest import FLAT, OUT, REPO, Page, targets_in, wait_for

SHOTS = OUT.parent / "screenshots"
RUNS = "FreeWheel is running. | Quit | Open"


@pytest.fixture
def app(start, driven):
    return start("--no-open", app=driven).ready()


def shoot(app, name: str) -> None:
    SHOTS.mkdir(parents=True, exist_ok=True)
    assert app.do(f"picture {SHOTS / name}.png") == "done"


@pytest.mark.parametrize("way", ["close", "quit", "press Quit"])
def test_ways_to_quit(app, way):
    said = app.shows("is running")
    shoot(app, "1-alone")  # first, so that there is a picture of what is wrong
    assert said == RUNS
    app.do(way)
    assert app.ended() == 0
    assert app.told == ""


@pytest.mark.parametrize("way", ["close", "quit"])
def test_asks_about_a_ride(app, port, way):
    with Page(port) as page:
        page.ride(2)
        app.shows("A ride is on")
        app.do(way)
        asks = app.shows("Save it and quit?")
        shoot(app, "2-asks-about-the-ride")
        assert asks == "A ride is on. Save it and quit? | Save ride and quit | Keep riding"
        assert app.do("return") == "done"  # the safe answer
        app.shows("FreeWheel is running. A ride is on.")
        app.do(way)
        app.shows("Save it and quit?")
        time.sleep(1)  # an answer within the first moment doesn't count
        app.do("press Save ride and quit")
        assert page.next("session.summary")["save_error"] is None
    assert app.ended() == 0
    assert ".fit" in app.rides
    assert targets_in(app.log)[-1] == FLAT


def test_logging_out_waits_for_the_ride_and_asks_nothing(app, port):
    with Page(port) as page:
        page.ride(2)
        app.do("log-out")
        page.next("app.state", lambda d: d["closing"])
    assert app.ended() == 0
    assert "signal=SIGTERM" in app.log
    assert ".fit" in app.rides
    assert targets_in(app.log)[-1] == FLAT


def test_logging_out_with_a_dialog_open(start, driven, port, browser):
    (browser.folder / "broken").touch()
    app = start(app=driven).ready()
    app.shows("no browser opened")
    with Page(port) as page:
        page.ride(2)
        app.do("log-out")
        page.next("app.state", lambda d: d["closing"])
    assert app.ended() == 0
    assert ".fit" in app.rides
    assert targets_in(app.log)[-1] == FLAT


def test_logging_out_with_the_last_dialog_open(start, driven, tmp_path):
    app = start("--no-open", "--page-dir", str(tmp_path), app=driven)
    app.shows("FreeWheel can't start | The page is missing")
    wait_for(lambda: app.bridge is None)
    app.do("log-out")
    app.ended()


def test_open_brings_up_the_page(app, port, browser):
    app.do("press Open")
    wait_for(lambda: browser() == [f"http://127.0.0.1:{port}/"])


def test_says_when_there_is_no_browser(start, driven, port, browser):
    (browser.folder / "broken").touch()
    app = start(app=driven).ready()
    assert f"http://127.0.0.1:{port}/" in app.shows("no browser opened")
    shoot(app, "3-no-browser")
    assert app.do("press OK") == "done"
    app.shows(RUNS)  # and goes on
    app.do("quit")
    assert app.ended() == 0


def test_quits_also_with_that_dialog_open(start, driven, port, browser):
    (browser.folder / "broken").touch()
    app = start(app=driven).ready()
    app.shows("no browser opened")
    with Page(port) as page:
        page.send("app.quit")
    assert app.ended() == 0


def test_a_problem_at_the_start_can_be_read(start, driven, tmp_path):
    app = start("--no-open", "--page-dir", str(tmp_path), app=driven)
    app.shows("FreeWheel can't start | The page is missing")
    wait_for(lambda: app.bridge is None)
    assert app.process.poll() is None
    assert app.do("press OK") == "done"
    assert app.ended() != 0


def test_opened_again_by_macos_it_brings_up_the_page(driven, port, tmp_path, browser):
    """With macOS's own `open`, as from the Finder: it starts no second one."""
    home = tmp_path / "home"
    home.mkdir()
    command = ["/usr/bin/open", "-g", "--env", f"HOME={home}", "--env"]
    command += [f"PATH={browser.env['PATH']}", driven, "--args"]
    command += ["--simulate", "--no-open", "--remote", "off", "--port", str(port)]
    subprocess.run(command, check=True)
    log = home / "Library/Logs/FreeWheel/freewheel.log"
    wait_for(lambda: log.exists() and "window_shown" in log.read_text())
    try:
        subprocess.run(["/usr/bin/open", "-g", driven], check=True)
        wait_for(lambda: browser() == [f"http://127.0.0.1:{port}/"])
        assert "button=open" in log.read_text()
    finally:
        with Page(port) as page:
            page.send("app.quit")
            page.next("app.state", lambda d: d["closing"])
    wait_for(lambda: "app_ended" in log.read_text())


def test_help_reaches_a_terminal(bundle):
    said = subprocess.run(
        [bundle / "Contents/MacOS/FreeWheel", "--help"],
        env={"HOME": str(REPO / "build"), "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert "--simulate" in said.stdout
