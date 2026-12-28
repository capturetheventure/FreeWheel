"""Starts the packed app, on this computer or in a clean container, and talks to it as
its page does. For GitHub's machines: it uses FreeWheel's real port, and Docker."""

from __future__ import annotations

import http.client
import json
import os
import re
import signal
import stat
import subprocess
import sys
import time
import uuid
from collections.abc import Callable
from pathlib import Path

import pytest
from websockets.sync.client import connect

PORT = 8765
HERE = "here"
REPO = Path(__file__).resolve().parents[3]
OUT = Path(os.environ.get("APP_DIR", REPO / "build" / "linux-app" / "out"))
START = {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}


def wait_for(what: Callable[[], object], seconds: float = 30, every: float = 0.05):
    until = time.monotonic() + seconds
    while True:
        if result := what():
            return result
        if time.monotonic() > until:
            raise AssertionError(f"waited {seconds} s in vain for {what}")
        time.sleep(every)


def answers(port: int = PORT) -> bool:
    try:
        return get("/", port)[0] == 200
    except (OSError, http.client.HTTPException):
        return False


def get(path: str, port: int = PORT) -> tuple[int, bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("GET", path)
        answer = connection.getresponse()
        return answer.status, answer.read()
    finally:
        connection.close()


class Window:
    """What the page is to the bridge."""

    def __init__(self) -> None:
        self._connection = connect(
            f"ws://127.0.0.1:{PORT}", origin=f"http://127.0.0.1:{PORT}", max_size=None
        )

    def __enter__(self) -> Window:
        self.ws = self._connection.__enter__()
        return self

    def __exit__(self, *error) -> None:
        self._connection.__exit__(*error)

    def send(self, type_: str, data: dict | None = None) -> None:
        self.ws.send(json.dumps({"type": type_, "v": 1, "ts": 0, "data": data or {}}))

    def next(self, type_: str, where: Callable[[dict], object] = lambda _: True, seconds=20):
        until = time.monotonic() + seconds
        while (left := until - time.monotonic()) > 0:
            message = json.loads(self.ws.recv(timeout=left))
            if message["type"] == type_ and where(message["data"]):
                return message["data"]
        raise AssertionError(f"no {type_}")

    def ride(self, seconds: float) -> None:
        self.send("session.start", START)
        self.next("telemetry.state", lambda d: (d["session_elapsed_s"] or 0) >= seconds)


class App:
    """One start of the app. `where` is an image, or HERE."""

    def __init__(self, where: str, folder: Path, *options: str, env: dict | None = None) -> None:
        self.where = where
        self.home = folder / "home"
        self.home.mkdir(exist_ok=True)
        self.container = None
        [file] = OUT.glob("*.AppImage")
        env = {"HOME": str(self.home), **(env or {})}
        if where == HERE:
            command = [str(self.read_only_copy(file, folder)), *options]
            clean = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
            self.process = subprocess.Popen(command, env=clean | env, start_new_session=True)
        else:
            self.container = f"freewheel-{uuid.uuid4().hex[:8]}"
            # There is no FUSE in a container, so the file unpacks itself.
            env |= {"APPIMAGE_EXTRACT_AND_RUN": "1"}
            command = ["docker", "run", "--rm", "--name", self.container, "--network", "host"]
            command += ["--user", f"{os.getuid()}:{os.getgid()}", "-v", f"{folder}:{folder}"]
            command += ["-v", f"{OUT}:/my downloads:ro"]
            # Docker's own rules keep a container from every D-Bus.
            command += ["--security-opt", "apparmor=unconfined"]
            for name, value in env.items():
                command += ["-e", f"{name}={value}"]
            command += [where, f"/my downloads/{file.name}", *options]
            self.process = subprocess.Popen(command)

    @staticmethod
    def read_only_copy(file: Path, folder: Path) -> Path:
        place = folder / "my downloads"
        if not place.exists():
            place.mkdir()
            (place / file.name).write_bytes(file.read_bytes())
            (place / file.name).chmod(0o555)
            place.chmod(0o555)
        return place / file.name

    @property
    def log(self) -> str:
        path = self.home / ".local/state/freewheel/freewheel.log"
        return path.read_text() if path.exists() else ""

    @property
    def rides(self) -> dict[str, Path]:
        """By the ending of their names."""
        return {p.suffix: p for p in (self.home / "FreeWheel/rides").glob("*")}

    @property
    def pid(self) -> int:
        """Python's own, not that of what unpacked it."""
        for folder in Path("/proc").glob("[0-9]*"):
            try:
                words = (folder / "cmdline").read_bytes().split(b"\0")
                home = f"HOME={self.home}\0".encode()
                if b"bridge.app" in words and home in (folder / "environ").read_bytes():
                    return int(folder.name)
            except OSError:
                continue
        raise AssertionError("it isn't running")

    def ready(self) -> App:
        def look() -> bool:
            assert self.process.poll() is None, f"ended with {self.process.returncode}\n{self.log}"
            return answers()

        wait_for(look, 60)
        return self

    def signal(self, number: signal.Signals) -> None:
        os.kill(self.pid, number)

    def ended(self, seconds: float = 20) -> int:
        return self.process.wait(seconds)

    def stop(self) -> None:
        if self.container:
            subprocess.run(["docker", "kill", self.container], capture_output=True)
        elif self.process.poll() is None:
            self.process.kill()
        self.process.wait(20)


@pytest.fixture
def start(tmp_path):
    apps: list[App] = []

    def begin(where: str, *options: str, env: dict | None = None) -> App:
        apps.append(App(where, tmp_path, *options, env=env))
        return apps[-1]

    yield begin
    for app in apps:
        app.stop()
    for app in apps[-1:]:
        print(app.log)
    wait_for(lambda: not answers())
    if (tmp_path / "my downloads").exists():
        (tmp_path / "my downloads").chmod(0o755)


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


class Bus:
    """A D-Bus of our own, with or without stand-ins on it."""

    def __init__(self, folder: Path) -> None:
        self.address = f"unix:path={folder / 'bus'}"
        self.events_file = folder / "events.jsonl"
        self.env = {"DBUS_SYSTEM_BUS_ADDRESS": self.address, "XDG_SESSION_ID": "1"}
        self.stand_in: subprocess.Popen | None = None
        self.daemon = subprocess.Popen(
            ["dbus-daemon", "--session", "--nofork", "--nopidfile", f"--address={self.address}"]
        )
        wait_for((folder / "bus").exists)

    def bluez(self, adapter: str = "on") -> Bus:
        if self.stand_in is not None:
            self.stand_in.kill()
            self.stand_in.wait()
            self.events_file.unlink()
        script = Path(__file__).with_name("stand_in.py")
        self.stand_in = subprocess.Popen(
            [sys.executable, script, self.address, self.events_file, "--adapter", adapter]
        )
        wait_for(lambda: self.events("ready"))
        return self

    def events(self, name: str, **with_: str) -> list[dict]:
        if not self.events_file.exists():
            return []
        events = [json.loads(line) for line in self.events_file.read_text().splitlines()]
        return [e for e in events if {"event": name, **with_}.items() <= e.items()]

    def close(self) -> None:
        for process in (self.stand_in, self.daemon):
            if process is not None:
                process.kill()
                process.wait()


@pytest.fixture
def bus(tmp_path):
    bus = Bus(tmp_path)
    yield bus
    bus.close()


def targets_in(log: str) -> list[str]:
    """What the trainer was told, from first to last."""
    return re.findall(r"trainer_target_applied .*raw=(\w+)", log)


FLAT = "11000000002833"
