"""The packed app, as a stranger would meet it."""

from __future__ import annotations

import os
import signal
import socket
import stat
import subprocess
import time
from pathlib import Path

import fitdecode
import pytest
from conftest import FLAT, HERE, PORT, REPO, Window, get, targets_in, wait_for

# Pinned, so that a red build means that the app has changed. Nothing is installed in them.
IMAGES = {
    "Ubuntu 22.04": "ubuntu@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f",
    "Debian 12": "debian@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c",
    "Ubuntu 26.04": "ubuntu@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd",
    "Fedora 44": "fedora@sha256:15da97ed9aa94dd3d92c3925eb89520f6c80e07ea7ee24cba848d1f8b6912b3e",
}
OLDEST = IMAGES["Ubuntu 22.04"]
everywhere = pytest.mark.parametrize("where", [HERE, *IMAGES.values()], ids=["runner", *IMAGES])

SIMULATED = ("--simulate", "--no-open")


def powers(fit: Path) -> list[int]:
    """As another program reads them."""
    with fitdecode.FitReader(fit) as reader:
        return [
            frame.get_value("power")
            for frame in reader
            if frame.frame_type == fitdecode.FIT_FRAME_DATA and frame.name == "record"
        ]


@pytest.mark.parametrize("image", IMAGES.values(), ids=IMAGES)
def test_the_containers_really_are_empty(image):
    look = "for each in python3 node gcc fusermount3; do command -v $each; done; ldd --version"
    said = subprocess.run(
        ["docker", "run", "--rm", image, "sh", "-c", look], capture_output=True, text=True
    )
    print(said.stdout.splitlines()[0])
    assert "/bin/" not in said.stdout.splitlines()[0]


@everywhere
def test_a_first_ride(start, where):
    began = time.monotonic()
    app = start(where, *SIMULATED).ready()
    print(f"START-UP {where}: {time.monotonic() - began:.2f} s")

    page = REPO / "web" / "dist"
    names = [p.relative_to(page).as_posix() for p in page.rglob("*") if p.is_file()]
    assert len(names) > 10
    for name in names:
        status, body = get(f"/{name}")
        assert status == 200, name
        if name not in ("index.html", "THIRD_PARTY_NOTICES.txt"):
            assert body == (page / name).read_bytes(), name
    assert b'<meta name="freewheel-app"' in get("/")[1]
    notices = get("/THIRD_PARTY_NOTICES.txt")[1].decode()
    for part in ("Python 3.", "bleak", "pydantic_core", "libfuse", "three.js"):
        assert part in notices
    # In Python's own source: its hashes, memory, decimals, regular expressions, TOML.
    for holder in ("HACL* Contributors", "Daan Leijen", "Stefan Krah", "Secret Labs", "Hukkinen"):
        assert holder in notices

    with Window() as window:
        state = window.next("app.state")
        assert state["log_file"].endswith("freewheel.log")
        window.send("routes.get_list")
        routes = window.next("routes.list")["routes"]
        assert len([r for r in routes if r["source"] == "standard"]) >= 10
        window.send("workouts.get_list")
        assert len(window.next("workouts.list")["workouts"]) >= 6
        window.ride(4)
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


# ---- Bluetooth ------------------------------------------------------------------------


@pytest.mark.parametrize("where", [HERE, OLDEST, IMAGES["Fedora 44"]], ids=["runner", "old", "new"])
def test_without_any_dbus_the_page_says_so(start, where, tmp_path):
    nowhere = {"DBUS_SYSTEM_BUS_ADDRESS": f"unix:path={tmp_path}/nothing"}
    app = start(where, "--no-open", env=nowhere if where == HERE else None).ready()
    with Window() as window:
        problem = window.next("app.state", lambda d: d["problem"])["problem"]
        assert "D-Bus" in problem["message"]
        window.send("control.start_scan", {"duration_s": 5})
        window.next("error", lambda d: d["ref_type"] == "control.start_scan")
        window.send("app.quit")
    assert app.ended() == 0


def test_what_is_wrong_with_bluetooth_and_that_it_is_gone(start, bus):
    app = start(HERE, "--no-open", env=bus.env).ready()
    with Window() as window:

        def problem(words: str) -> None:
            window.next("app.state", lambda d: d["problem"] and words in d["problem"]["message"])

        problem("bluetoothd")
        bus.bluez("none")
        problem("no Bluetooth")
        bus.bluez("off")
        problem("turned off")
        bus.bluez("on")
        window.next("app.state", lambda d: d["problem"] is None)
        window.send("app.quit")
    assert app.ended() == 0


def _ride_the_stand_in(window: Window, bus) -> None:
    window.send("control.start_scan", {"duration_s": 20})
    found = window.next("sensor.discovered", lambda d: d["devices"])["devices"][0]
    assert found["name"] == "Stand-in trainer"
    window.send("control.connect_device", {"id": found["id"], "role": "trainer"})
    window.next("trainer.state", lambda d: d["controllable"])
    window.send("control.stop_scan")
    window.ride(3)
    assert window.next("telemetry.state")["power_w"] == 180
    # Hold a power: nobody should be left with that.
    window.send("control.set_resistance", {"mode": "erg", "erg_watts": 250})
    wait_for(lambda: any(e["raw"] == "05fa00" for e in bus.events("written")))


@pytest.mark.parametrize("where", [HERE, OLDEST, IMAGES["Fedora 44"]], ids=["runner", "old", "new"])
@pytest.mark.parametrize("end", ["quit", "SIGTERM"])
def test_finds_and_rides_a_trainer_over_bluez(start, bus, where, end):
    bus.bluez()
    app = start(where, "--no-open", env=bus.env).ready()
    with Window() as window:
        _ride_the_stand_in(window, bus)
        if end == "quit":
            window.send("app.quit", {"end_ride": True})
        else:
            app.signal(signal.SIGTERM)
        window.next("app.state", lambda d: d["closing"])
    assert app.ended() == 0
    assert bus.events("written")[-1]["raw"] == FLAT
    assert bus.events("disconnected")
    assert len(powers(app.rides[".fit"])) >= 3


@pytest.mark.parametrize(
    ("number", "why"), [(signal.SIGUSR1, "shutting down"), (signal.SIGUSR2, "logging off")]
)
def test_the_computer_waits_until_the_trainer_is_flat(start, bus, number, why):
    bus.bluez()
    app = start(HERE, "--no-open", env=bus.env).ready()
    with Window() as window:
        _ride_the_stand_in(window, bus)
        bus.stand_in.send_signal(number)
        window.next("app.state", lambda d: d["closing"])
    assert app.ended() == 0
    assert why in app.log
    released = wait_for(lambda: bus.events("lock released", what="shutdown"))[0]
    flat = bus.events("written")[-1]
    assert flat["raw"] == FLAT
    assert flat["at"] <= released["at"]
    assert ".fit" in app.rides


# ---- Starting and ending ------------------------------------------------------------------


@pytest.fixture
def desktop(tmp_path):
    """Programs of a desktop that write down how they were started."""
    folder = tmp_path / "bin"
    folder.mkdir()
    for name in ("xdg-open", "zenity"):
        program = folder / name
        program.write_text(
            f'#!/bin/sh\necho "$@" >> "{folder}/{name}.said"\nenv > "{folder}/{name}.env"\n'
        )
        program.chmod(program.stat().st_mode | stat.S_IXUSR)

    def said(name: str) -> str:
        file = folder / f"{name}.said"
        return file.read_text() if file.exists() else ""

    said.env = {"PATH": f"{folder}:{os.environ['PATH']}", "DISPLAY": ":77"}
    said.folder = folder
    return said


def test_opening_it_twice_shows_the_page_twice(start, desktop):
    first = start(HERE, "--simulate", env=desktop.env).ready()
    address = f"http://127.0.0.1:{PORT}/\n"
    wait_for(lambda: desktop("xdg-open") == address)
    with Window() as window:
        window.ride(1)
        second = start(HERE, env=desktop.env)
        assert second.ended() == 0
        assert desktop("xdg-open") == address * 2
        window.next("telemetry.state", lambda d: d["session_state"] == "riding")
        window.send("app.quit", {"end_ride": True})
        window.next("app.state", lambda d: d["closing"])
        # Opened again before the first one is gone: it takes over.
        third = start(HERE, "--simulate", env=desktop.env)
    assert first.ended() == 0
    third.ready()
    wait_for(lambda: desktop("xdg-open") == address * 3)
    assert desktop("zenity") == ""
    told = (desktop.folder / "xdg-open.env").read_text()
    for name in ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHON", "APPIMAGE", "APPDIR", ".mount_"):
        assert name not in told, name


def test_two_at_the_same_moment(start, desktop):
    both = [start(HERE, "--simulate", env=desktop.env) for _ in range(2)]
    wait_for(lambda: any(app.process.poll() is not None for app in both))
    [one] = [app for app in both if app.process.poll() is not None]
    [other] = [app for app in both if app is not one]
    assert one.ended() == 0
    assert other.ready()


def test_another_program_has_the_port(start, desktop):
    with socket.create_server(("127.0.0.1", PORT)) as other:
        other.settimeout(20)
        app = start(HERE, "--simulate", env=desktop.env)
        connection, _ = other.accept()
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi")
        connection.close()
        assert app.ended() == 1
    assert f"port {PORT}" in desktop("zenity")
    assert "freewheel.log" in desktop("zenity")
    assert desktop("xdg-open") == ""


def test_no_browser(start, desktop):
    (desktop.folder / "xdg-open").write_text("#!/bin/sh\nexit 3\n")
    # Without the browsers of this machine.
    for name in ("sh", "env", "readlink", "dirname", "fusermount3"):
        (desktop.folder / name).symlink_to(
            subprocess.check_output(["which", name], text=True).strip()
        )
    env = {**desktop.env, "PATH": str(desktop.folder)}
    start(HERE, "--simulate", env=env).ready()
    wait_for(lambda: f"http://127.0.0.1:{PORT}/" in desktop("zenity"))


def test_a_crash_at_the_start_is_shown(start, desktop, tmp_path):
    paired = tmp_path / "home" / ".config" / "freewheel" / "paired-devices.json"
    paired.parent.mkdir(parents=True)
    paired.write_text("{broken")
    app = start(HERE, env=desktop.env)
    assert app.ended() == 1
    assert str(paired) in desktop("zenity")


def test_a_ride_survives_a_kill(start):
    app = start(HERE, *SIMULATED).ready()
    with Window() as window:
        window.ride(3)
        app.signal(signal.SIGKILL)
    app.ended()
    assert ".fit" not in app.rides
    wait_for(lambda: "/.mount_FreeWh" not in Path("/proc/mounts").read_text())
    again = start(HERE, *SIMULATED).ready()
    assert len(powers(again.rides[".fit"])) >= 2


# ---- What it asks of the computer -----------------------------------------------------------


def _cpu_s(pid: int) -> float:
    fields = Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()
    return (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")


def test_does_little_when_forgotten(start, bus):
    bus.bluez()
    app = start(HERE, "--no-open", env=bus.env).ready()
    time.sleep(3)
    before = _cpu_s(app.pid)
    time.sleep(20)
    share = (_cpu_s(app.pid) - before) / 20
    memory = Path(f"/proc/{app.pid}/status").read_text().split("VmRSS:")[1].split("kB")[0]
    print(f"IDLE: {share:.2%} of one core, {int(memory) // 1024} MB")
    assert share < 0.05


def test_keeps_the_computer_awake_only_during_a_ride(start, bus):
    """With the real systemd-inhibit. It asks the stand-in, because the real logind says
    no to a user who isn't sitting at the computer."""
    bus.bluez()
    app = start(HERE, *SIMULATED, env=bus.env).ready()
    with Window() as window:
        window.ride(1)
        wait_for(lambda: bus.events("inhibit", what="idle:sleep"))
        assert not bus.events("lock released", what="idle:sleep")
        window.send("session.stop", {"save": False})
        wait_for(lambda: bus.events("lock released", what="idle:sleep"))
        window.send("app.quit")
    assert app.ended() == 0
