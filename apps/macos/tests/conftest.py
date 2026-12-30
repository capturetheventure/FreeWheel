"""Starts the packed Mac app, copied out of its disk image, and talks to it as its page does.

Every test has a home folder and a port of its own, so they can run on a Mac that somebody
rides with, and at the same time as each other. Only simulated trainers are used."""

from __future__ import annotations

import http.client
import json
import os
import queue
import re
import signal
import socket
import stat
import subprocess
import threading
import time
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path

import pytest
from websockets.sync.client import connect

REPO = Path(__file__).resolve().parents[3]
OUT = Path(os.environ.get("APP_DIR", REPO / "build" / "macos-app" / "out"))
START = {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}
FLAT = "11000000002833"
CLEAN = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"}


def wait_for(what: Callable[[], object], seconds: float = 30, every: float = 0.05):
    until = time.monotonic() + seconds
    while True:
        if result := what():
            return result
        if time.monotonic() > until:
            raise AssertionError(f"waited {seconds} s in vain for {what}")
        time.sleep(every)


def get(path: str, port: int) -> tuple[int, bytes]:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("GET", path)
        answer = connection.getresponse()
        return answer.status, answer.read()
    finally:
        connection.close()


def answers(port: int) -> bool:
    try:
        return get("/", port)[0] == 200
    except (OSError, http.client.HTTPException):
        return False


def targets_in(log: str) -> list[str]:
    """What the trainer was told, from first to last."""
    return re.findall(r"trainer_target_applied .*raw=(\w+)", log)


class Page:
    """What the page is to the bridge."""

    def __init__(self, port: int) -> None:
        self._connection = connect(
            f"ws://127.0.0.1:{port}", origin=f"http://127.0.0.1:{port}", max_size=None
        )

    def __enter__(self) -> Page:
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
    """One start of the app."""

    def __init__(self, bundle: Path, folder: Path, port: int, *options: str, env=None) -> None:
        self.home = folder / "home"
        self.home.mkdir(exist_ok=True)
        self.port = port
        # No remote: looking for one would make macOS ask about the local network.
        always = ["--simulate", "--remote", "off", "--port", str(port)]
        self.process = subprocess.Popen(
            [bundle / "Contents/MacOS/FreeWheel", *always, *options],
            env={**CLEAN, "HOME": str(self.home), **(env or {})},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        self.told = ""  # in dialogs
        self._answers: queue.SimpleQueue[str] = queue.SimpleQueue()
        for read in (self._read_answers, self._read_dialogs):
            threading.Thread(target=read, daemon=True).start()

    def _read_answers(self) -> None:
        for line in self.process.stdout:
            if line.startswith("DRIVER "):
                self._answers.put(line.removeprefix("DRIVER ").strip())

    def _read_dialogs(self) -> None:
        for line in self.process.stderr:
            self.told += line

    def do(self, what: str) -> str:
        """Only for one with the driver in it."""
        self.process.stdin.write(what + "\n")
        self.process.stdin.flush()
        until = time.monotonic() + 10
        while time.monotonic() < until:
            with suppress(queue.Empty):
                return self._answers.get(timeout=0.1)
            if self.process.poll() is not None:
                return "it has ended"
        raise AssertionError(f"no answer to {what!r}")

    def shows(self, text: str) -> str:
        return wait_for(lambda: text in (seen := self.do("look")) and seen)

    @property
    def log(self) -> str:
        path = self.home / "Library/Logs/FreeWheel/freewheel.log"
        return path.read_text() if path.exists() else ""

    @property
    def rides(self) -> dict[str, Path]:
        """By the ending of their names."""
        return {p.suffix: p for p in (self.home / "FreeWheel/rides").glob("*")}

    @property
    def bridge(self) -> int | None:
        """The process that the app has started."""
        command = ["pgrep", "-f", f"bridge.app .*--port {self.port}( |$)"]
        found = subprocess.run(command, capture_output=True, text=True).stdout.split()
        return int(found[0]) if found else None

    def ready(self) -> App:
        def look() -> bool:
            assert self.process.poll() is None, f"{self.process.returncode}\n{self.log}{self.told}"
            return answers(self.port) and "window_shown" in self.log

        wait_for(look)
        return self

    def ended(self, seconds: float = 20) -> int:
        return self.process.wait(seconds)

    def stop(self) -> None:
        for pid in (self.process.pid if self.process.poll() is None else None, self.bridge):
            if pid is not None:
                os.kill(pid, signal.SIGKILL)
        self.process.wait(20)


@pytest.fixture(scope="session")
def disk(tmp_path_factory):
    """The disk image, opened as a double click does, but without a window in the Finder."""
    [file] = OUT.glob("*.dmg")
    # macOS opens the same file only once, and other tests may run beside these.
    copy = tmp_path_factory.mktemp("my downloads") / file.name
    copy.write_bytes(file.read_bytes())
    place = tmp_path_factory.mktemp("disk")
    command = ["hdiutil", "attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint"]
    subprocess.run([*command, place, copy], check=True)
    yield place
    subprocess.run(["hdiutil", "detach", "-quiet", "-force", place], check=True)


@pytest.fixture(scope="session")
def bundle(disk, tmp_path_factory) -> Path:
    """The app, where a stranger might have dragged it."""
    place = tmp_path_factory.mktemp("my apps") / "FreeWheel.app"
    subprocess.run(["ditto", disk / "FreeWheel.app", place], check=True)
    return place


@pytest.fixture(scope="session")
def driven(bundle, tmp_path_factory) -> Path:
    """The same, but it can be told what to do. Of another name for macOS, so that it takes
    this one for no other FreeWheel on this Mac."""
    place = tmp_path_factory.mktemp("driven") / "FreeWheel.app"
    subprocess.run(["ditto", bundle, place], check=True)
    info = place / "Contents/Info.plist"
    name = "io.github.capturetheventure.freewheel.test"
    subprocess.run(["plutil", "-replace", "CFBundleIdentifier", "-string", name, info], check=True)
    source = Path(__file__).parent
    program = place / "Contents/MacOS/FreeWheel"
    files = [source.parent / "App.swift", source / "driver/main.swift"]
    subprocess.run(["swiftc", "-swift-version", "5", "-o", program, *files], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", place], check=True, capture_output=True)
    return place


@pytest.fixture
def port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as free:
        return free.getsockname()[1]


@pytest.fixture
def browser(tmp_path):
    """Stands in for `open`, and writes down what it was told and with which settings."""
    folder = tmp_path / "bin"
    folder.mkdir()
    program = folder / "open"
    program.write_text(
        f'#!/bin/sh\necho "$@" >> "{folder}/said"\nenv > "{folder}/env"\n'
        f'[ ! -e "{folder}/broken" ]\n'
    )
    program.chmod(program.stat().st_mode | stat.S_IXUSR)

    def said() -> list[str]:
        file = folder / "said"
        return file.read_text().splitlines() if file.exists() else []

    said.folder = folder
    said.env = {"PATH": f"{folder}:{CLEAN['PATH']}"}
    return said


@pytest.fixture
def start(tmp_path, bundle, port, browser):
    """Starts it. With `app`, another one than the packed one."""
    apps: list[App] = []

    def begin(*options: str, app: Path = bundle, env: dict | None = None) -> App:
        apps.append(App(app, tmp_path, port, *options, env=browser.env | (env or {})))
        return apps[-1]

    yield begin
    for app in apps:
        app.stop()
    for app in apps[-1:]:
        print(app.log, app.told)
