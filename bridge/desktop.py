"""What the app has to do with the desktop: open the page, its small window, and say what
is wrong when there is no page to say it on.

Linux and macOS have their own ways here. Windows gets its own with its app.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import sys
import webbrowser
from pathlib import Path

import structlog

from bridge.app_window import AppWindow
from bridge.window_mac import NAME, MacWindow

log = structlog.get_logger(__name__)

# `xdg-open` may turn into the browser itself, and then only ends with it.
OPENED_AFTER_S = 8.0
# A dialog that can't be shown gives up at once.
DIALOG_FAILS_WITHIN_S = 1.5

_BROWSERS = ("firefox", "google-chrome", "chromium", "chromium-browser", "brave-browser")

# What the package sets for itself. A program we start must not take it for its own:
# a browser would think that it is the AppImage.
_OURS = ("APPDIR", "APPIMAGE", "ARGV0", "OWD")

# The desktop's permission to come to the front, for what was opened. That is the page:
# the browser is to have it, and not the small window.
_TO_THE_FRONT = ("DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN")

# Where a package puts it.
_ICON = Path(sys.prefix) / "share" / "freewheel" / "icon.png"


# On a Mac the app is there before the bridge, and holds the window.
_mac_window: MacWindow | None = None


def forget_the_package() -> None:
    """From here on, programs that we start get the environment that we were started in."""
    global _mac_window
    if os.environ.pop(NAME, None) and sys.platform == "darwin":
        _mac_window = MacWindow()
    for name in _OURS:
        os.environ.pop(name, None)


def open_page(address: str) -> bool:
    """Whether a browser took it. Can take some seconds."""
    if sys.platform == "darwin":
        return _works(["open", address], OPENED_AFTER_S)
    if sys.platform != "linux":
        return webbrowser.open(address)
    if not _has_display():
        return False
    # Not Python's `webbrowser`: it doesn't notice when `xdg-open` finds none, and
    # may start one for a terminal that isn't there.
    commands = [["xdg-open", address], ["gio", "open", address]]
    commands += [[browser, address] for browser in _BROWSERS]
    return any(_works(command, OPENED_AFTER_S) for command in commands)


def window() -> AppWindow | None:
    """The app's small window, not shown yet. None if there can't be one here."""
    if sys.platform == "darwin":
        return _mac_window
    if sys.platform != "linux" or not _has_display():
        return None
    command = [sys.executable, "-I", "-X", "utf8", "-m", "bridge.window_gtk"]
    if _ICON.is_file():
        command.append(str(_ICON))
    env = {name: value for name, value in os.environ.items() if name not in _TO_THE_FRONT}
    return AppWindow(command, env)


def tell(title: str, text: str) -> bool:
    """Shows it in a dialog, or as a notification. False if nobody can have seen it."""
    if sys.platform == "darwin":
        return _mac_window is not None and _mac_window.tell(title, text)
    if sys.platform != "linux":
        return False
    if _has_display() and any(
        _works(command, DIALOG_FAILS_WITHIN_S) for command in _dialogs(title, text)
    ):
        return True
    try:
        asyncio.run(_notify(title, text))
    except Exception as e:
        log.warning("notification_failed", error=repr(e))
        return False
    return True


def _has_display() -> bool:
    return bool(os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY"))


def _dialogs(title: str, text: str) -> list[list[str]]:
    zenity = ["zenity", "--error", "--no-markup", "--width=480", f"--title={title}"]
    zenity.append(f"--text={text}")
    kdialog = ["kdialog", "--title", title, "--error", text]
    is_kde = "KDE" in os.environ.get("XDG_CURRENT_DESKTOP", "").upper()
    return [kdialog, zenity] if is_kde else [zenity, kdialog]


def _works(command: list[str], patience_s: float) -> bool:
    """Whether it ends well, or is still running after a while."""
    program = shutil.which(command[0])
    if program is None:
        return False
    try:
        process = subprocess.Popen(
            [program, *command[1:]],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            # Closing us, by whatever means, must not close the browser.
            start_new_session=True,
        )
        code = process.wait(patience_s)
    except subprocess.TimeoutExpired:
        return True
    except OSError as e:
        log.info("program_failed", program=command[0], error=str(e))
        return False
    if code != 0:
        log.info("program_failed", program=command[0], code=code)
    return code == 0


async def _notify(title: str, text: str) -> None:
    from dbus_fast import Message, MessageType, Variant
    from dbus_fast.aio import MessageBus

    async with asyncio.timeout(5):
        bus = await MessageBus().connect()
        try:
            urgent = {"urgency": Variant("y", 2)}
            answer = await bus.call(
                Message(
                    destination="org.freedesktop.Notifications",
                    path="/org/freedesktop/Notifications",
                    interface="org.freedesktop.Notifications",
                    member="Notify",
                    signature="susssasa{sv}i",
                    body=["FreeWheel", 0, "dialog-error", title, text, [], urgent, 0],
                )
            )
        finally:
            bus.disconnect()
    if answer.message_type is MessageType.ERROR:
        raise OSError(answer.error_name)
