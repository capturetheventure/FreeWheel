"""The packed Mac app, as it is, from its start to its end."""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import time
from pathlib import Path

import fitdecode
import pytest
from conftest import FLAT, REPO, Page, answers, get, targets_in, wait_for


def powers(fit: Path) -> list[int]:
    """As another program reads them."""
    with fitdecode.FitReader(fit) as reader:
        return [
            frame.get_value("power")
            for frame in reader
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "record"
        ]


def test_a_first_ride(start, bundle, port):
    began = time.monotonic()
    app = start("--no-open").ready()
    print(f"START-UP: {time.monotonic() - began:.2f} s")

    page = REPO / "web" / "dist"
    names = [p.relative_to(page).as_posix() for p in page.rglob("*") if p.is_file()]
    assert len(names) > 10
    for name in names:
        status, body = get(f"/{name}", port)
        assert status == 200, name
        if name not in ("index.html", "THIRD_PARTY_NOTICES.txt"):
            assert body == (page / name).read_bytes(), name
    assert b"pyobjc-core" in get("/THIRD_PARTY_NOTICES.txt", port)[1]

    with Page(port) as window:
        assert window.next("app.state")["log_file"].endswith("Library/Logs/FreeWheel/freewheel.log")
        window.ride(4)
        assert subprocess.run(["pgrep", "-f", f"caffeinate .*-w {app.bridge}"]).returncode == 0
        window.send("app.quit")
        assert window.next("error")["message"] == "A ride is on."
        window.send("app.quit", {"end_ride": True})
        assert window.next("session.summary")["save_error"] is None
        window.next("app.state", lambda d: d["closing"])
    assert app.ended() == 0
    assert len(powers(app.rides[".fit"])) >= 3
    assert targets_in(app.log)[-1] == FLAT
    assert "Traceback" not in app.log
    assert "[error" not in app.log
    assert app.told == ""
    # With a single file more in it, macOS would call it damaged.
    subprocess.run(["codesign", "--verify", "--strict", "--deep", bundle], check=True)


def test_opening_it_twice_shows_the_page_twice(start, port, browser):
    first = start().ready()
    address = f"http://127.0.0.1:{port}/"
    wait_for(lambda: browser() == [address])
    second = start()
    assert second.ended() == 0
    assert browser() == [address] * 2
    assert first.process.poll() is None
    told = (browser.folder / "env").read_text()
    assert "FREEWHEEL" not in told
    assert "PYTHON" not in told


def test_another_program_has_the_port(start, port, browser):
    with socket.create_server(("127.0.0.1", port)) as other:
        other.settimeout(20)
        app = start()
        connection, _ = other.accept()
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi")
        connection.close()
        # The dialog stays until somebody has read it.
        wait_for(lambda: f"port {port}" in app.told and "freewheel.log" in app.told)
        wait_for(lambda: app.bridge is None)
        assert app.process.poll() is None
    assert browser() == []


@pytest.mark.parametrize("number", [signal.SIGTERM, signal.SIGINT], ids=["TERM", "INT"])
def test_told_to_stop_it_saves_the_ride(start, port, number):
    app = start("--no-open").ready()
    with Page(port) as window:
        window.ride(2)
        os.kill(app.process.pid, number)
        window.next("app.state", lambda d: d["closing"])
    app.ended()
    assert app.told == ""
    assert targets_in(app.log)[-1] == FLAT
    assert ".fit" in app.rides


def test_killed_without_a_ride_it_is_gone(start, port):
    app = start("--no-open").ready()
    wait_for(lambda: targets_in(app.log))
    os.kill(app.process.pid, signal.SIGKILL)
    wait_for(lambda: not answers(port))
    wait_for(lambda: app.bridge is None)
    assert targets_in(app.log)[-1] == FLAT


def test_killed_during_a_ride_the_ride_goes_on(start, port):
    app = start("--no-open").ready()
    with Page(port) as window:
        window.ride(1)
        os.kill(app.process.pid, signal.SIGKILL)
        wait_for(lambda: "window_gone" in app.log)
        window.next("telemetry.state", lambda d: d["session_elapsed_s"] >= 3)
        window.send("app.quit", {"end_ride": True})
        window.next("app.state", lambda d: d["closing"])
    wait_for(lambda: app.bridge is None)
    assert ".fit" in app.rides


def test_a_frozen_window_holds_up_nothing(start, port):
    app = start("--no-open").ready()
    os.kill(app.process.pid, signal.SIGSTOP)
    with Page(port) as window:
        window.ride(2)
        window.send("app.quit", {"end_ride": True})
        window.next("app.state", lambda d: d["closing"])
    wait_for(lambda: ".fit" in app.rides and not answers(port))


def test_a_ride_survives_a_crash_of_the_bridge(start, port):
    app = start("--no-open").ready()
    with Page(port) as window:
        window.ride(3)
        os.kill(app.bridge, signal.SIGKILL)
    wait_for(lambda: "stopped because of an error" in app.told)
    assert ".fit" not in app.rides
    app.stop()
    again = start("--no-open").ready()
    assert len(powers(again.rides[".fit"])) >= 2
