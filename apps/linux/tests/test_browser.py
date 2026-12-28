"""The app opens a real browser on a virtual screen, as xdg-open finds it."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import pytest
from conftest import HERE, OUT, Window, wait_for
from devtools import ChromePage, FirefoxPage, Page

SHOTS = OUT.parent / "screenshots"
# The part of the screen in which both browsers show only the 3D view, see the pictures: below
# the buttons at the top, above the choices at the foot, and right of the route's plate.
WORLD = (515, 200, 1050, 760)
MESSAGE = (300, 150, 750, 320)  # where the page says what is wrong with it
PORT = 9333
TOOLS = {"PATH": os.environ["PATH"]}
# There is no graphics card here. Mesa draws instead, as on any Linux without one. With
# SwiftShader, its other way, Chrome's graphics process ends before the first picture.
COMMANDS = {
    "chrome": "google-chrome --ignore-gpu-blocklist --use-gl=angle --use-angle=gl"
    " --no-first-run --user-data-dir={profile} --window-size=1050,880 --window-position=0,0",
    "firefox": "firefox --profile {profile} --width 1050 --height 880",
}
# Shares of the 3D view that have to have such colours. An empty one has none of them; it
# is as blue as the sky, which is why the sky isn't here.
SEEN = {
    "land": (0.03, lambda r, g, b: g > r + 4 and g > b + 20),
    "road": (0.02, lambda r, g, b: max(r, g, b) - min(r, g, b) < 24 and 40 < max(r, g, b) < 150),
    "jersey": (0.001, lambda r, g, b: b > r + 60 and b < 190 and r < 90),
}
OF_THE_PACKAGE = ("LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHON", "APPIMAGE", "APPDIR", ".mount_")


def write(file: Path, text: str) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)


@pytest.fixture(params=COMMANDS)
def screen(request, tmp_path):
    display = ":78"
    server = subprocess.Popen(["Xvfb", display, "-screen", "0", "1440x900x24"])
    wait_for(Path("/tmp/.X11-unix/X78").exists)

    def picture(name: str) -> Path:
        return SHOTS / f"{request.param}-{name}.png"

    def shoot(name: str) -> None:
        SHOTS.mkdir(parents=True, exist_ok=True)
        command = ["import", "-display", display, "-window", "root", picture(name)]
        subprocess.run(command, check=True, timeout=60)

    program, profile = tmp_path / "browser", tmp_path / "profile"
    profile.mkdir()
    command = COMMANDS[request.param].format(profile=profile)
    program.write_text(f'#!/bin/sh\nexec {command} --remote-debugging-port={PORT} "$@"\n')
    program.chmod(0o755)
    # The rider's default browser, where xdg-open looks for it.
    home = tmp_path / "home"
    write(
        home / ".local/share/applications/browser.desktop",
        f"[Desktop Entry]\nType=Application\nName=Browser\nExec={program} %u\n"
        "MimeType=x-scheme-handler/http;\n",
    )
    write(
        home / ".config/mimeapps.list",
        "[Default Applications]\nx-scheme-handler/http=browser.desktop\n",
    )

    shoot.env = {"DISPLAY": display}
    shoot.picture = picture
    shoot.browser = request.param
    yield shoot
    shoot("last")
    for pid, _ in browsers(home):
        os.kill(pid, 9)
    server.kill()
    server.wait()


def browsers(home: Path) -> list[tuple[int, str]]:
    """Those that this test's app has started, with their environment."""
    found = []
    for folder in Path("/proc").glob("[0-9]*"):
        try:
            program = (folder / "exe").readlink().name
            env = (folder / "environ").read_text(errors="replace")
        except OSError:
            continue
        if program.startswith(("chrome", "firefox")) and f"HOME={home}\0" in env:
            found.append((int(folder.name), env))
    return found


def search(env: dict) -> str:
    """The app's small window."""
    command = ["xdotool", "search", "--onlyvisible", "--class", "^freewheel$"]
    done = subprocess.run(command, env=TOOLS | env, capture_output=True, text=True)
    [one] = done.stdout.split()
    return one


def parent(pid: int) -> int | None:
    try:
        # After the name, which may have anything in it.
        return int(Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[1])
    except OSError:
        return None


def pixels(picture: Path, box: tuple[int, int, int, int]) -> list[tuple[int, int, int]]:
    left, top, right, bottom = box
    crop = f"{right - left}x{bottom - top}+{left}+{top}"
    command = ["convert", picture, "-crop", crop, "-depth", "8", "rgb:-"]
    raw = subprocess.run(command, check=True, capture_output=True, timeout=60).stdout
    return list(zip(raw[::3], raw[1::3], raw[2::3], strict=True))


def look_at(picture: Path) -> tuple[int, dict[str, float]]:
    """How many different colours the 3D view has, roughly, and the share of each kind."""
    view = pixels(picture, WORLD)
    shares = {k: sum(is_it(*p) for p in view) / len(view) for k, (_, is_it) in SEEN.items()}
    return len({(r >> 4, g >> 4, b >> 4) for r, g, b in view}), shares


def draws_the_world(page: Page, seconds: float = 400) -> dict:
    """Waits until the page shows its first world, by what the page itself says."""
    until = time.monotonic() + seconds
    while True:
        state = page.state()
        assert state["fatal"] is None and state["failed"] is None, (state, page.console)
        # The loading screen has gone, and so has the still picture over the 3D view.
        if state["curtain"] is None and state["still"] in (None, "0"):
            break
        assert time.monotonic() < until, (state, page.console)
        time.sleep(3)
    # Things are still being drawn. The page of a lost context has all of the above, too.
    wait_for(lambda: page.state()["draws"] > state["draws"] + 500, 120, every=2)
    state = page.state()
    assert state["problems"] == [], page.console
    return state


def test_opens_in_a_real_browser(start, bus, screen, tmp_path):
    bus.bluez("off")
    app = start(HERE, env={**bus.env, **screen.env}).ready()
    # The browser's page has connected, which takes its scripts and its origin.
    wait_for(lambda: "client_connected" in app.log, 90)
    found = wait_for(lambda: browsers(tmp_path / "home"))
    pids = {pid for pid, _ in found}
    for pid, env in found:
        if parent(pid) in pids:
            continue  # started by the browser, which may add things of its own
        for name in OF_THE_PACKAGE:
            assert name not in env, name
    page = (ChromePage if screen.browser == "chrome" else FirefoxPage)(PORT)
    page.listen_in()
    says = "document.body.innerText"
    wait_for(lambda: "Bluetooth" in page.ask(says), 60, every=1)
    # The small window came first and lies below the browser, as there is no window manager
    # here. Beside it both can be seen.
    small = search(screen.env)
    subprocess.run(
        ["xdotool", "windowmove", small, "1060", "90"], env=TOOLS | screen.env, check=True
    )
    time.sleep(1)
    screen("1-bluetooth-is-off")
    bus.bluez("on")
    with Window() as window:
        window.next("app.state", lambda d: d["problem"] is None)
    print(draws_the_world(page))
    print(*page.console, sep="\n")
    assert "Find your devices" in page.ask(says)
    screen("2-start")
    colours, shares = look_at(screen.picture("2-start"))
    print(colours, shares)
    assert colours > 100
    for name, (at_least, _) in SEEN.items():
        assert shares[name] > at_least, (name, shares)

    # The browser's graphics may give up at any time. The page then has to say so.
    gl = "document.querySelector('#view').getContext('webgl2')"
    page.ask(f"{gl}.getExtension('WEBGL_lose_context').loseContext()")
    wait_for(lambda: "3D view has stopped" in (page.state()["failed"] or ""), 60, every=1)
    time.sleep(3)  # it fades in
    screen("3-graphics-gave-up")
    message = pixels(screen.picture("3-graphics-gave-up"), MESSAGE)
    assert sum(max(p) < 50 for p in message) > len(message) / 4  # dark, over the empty view
    with Window() as window:
        window.send("app.quit")
        assert app.ended() == 0
    wait_for(lambda: "FreeWheel is closed" in page.ask(says), 60, every=1)
    time.sleep(3)
    screen("4-closed")
    page.close()
    assert browsers(tmp_path / "home")  # it is the rider's, not ours to close
