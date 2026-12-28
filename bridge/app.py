"""FreeWheel as an app: one file that is opened, without a terminal.

The bridge and the page, as `freewheel` starts them (`bridge.page`), and what only a
terminal did there:

- The browser opens by itself. Opening the app again brings the page up again.
- A small window says that it runs, also when the page is closed (`bridge.app_window`).
- The page or that window quits it, or it stops by itself once it was forgotten
  (`bridge.app_desk`).
- What goes wrong is shown on the page. If there is none yet, in a dialog.
- The log goes to a file.

This is the same on every system. What differs is in `bridge.desktop`, and in the
packages, which put a Python and the built page around it (`apps/`).
"""

from __future__ import annotations

import errno
import http.client
import os
import platform
import re
import socket
import sys
import threading
import time
from collections.abc import Callable
from importlib.metadata import version
from pathlib import Path
from typing import Any, Literal

import click
import structlog
from websockets.http11 import Request, Response

from bridge import desktop, server
from bridge.app_desk import App
from bridge.app_log import LogFile, default_log_path
from bridge.app_window import AppWindow
from bridge.bluetooth_check import check_for_this_system
from bridge.page import Page

log = structlog.get_logger(__name__)

# Where a package puts the built page: beside its own Python.
PAGE_DIR = Path(sys.prefix) / "share" / "freewheel" / "page"

# A FreeWheel that is just starting answers when it is ready.
ANSWER_S = 15.0
# One that is closing may take a call and never answer it.
CLOSING_ANSWER_S = 1.0

# Letting go of the trainer can take a while if it doesn't answer.
CLOSING_S = 30.0

# The page comes after the small window, so that it ends up in front of it. It doesn't wait
# longer than this for a window that is slow.
WINDOW_FIRST_S = 1.5

_FREEWHEEL = re.compile(rb'<meta name="freewheel-bridge"')
_CLOSING = b'\n    <meta name="freewheel-closing" content="yes" />'


class AppPage(Page):
    def __init__(
        self,
        folder: Path,
        app_version: str,
        *,
        open_browser: bool = True,
        closing: Callable[[], bool] = lambda: False,
        window: AppWindow | None = None,
    ) -> None:
        mark = f'\n    <meta name="freewheel-app" content="{app_version}" />'
        super().__init__(folder, open_browser=open_browser, marks=mark.encode())
        self._closing = closing
        self._window = window

    def respond(self, request: Request, extra_origins: tuple[str, ...] = ()) -> Response | None:
        if self._closing() and not self._marks.endswith(_CLOSING):
            self._marks += _CLOSING
        return super().respond(request, extra_origins)

    def announce(self, port: int) -> None:
        if self._open_browser:
            # The bridge goes on meanwhile: the browser is about to ask it for the page.
            threading.Thread(target=self._show, args=(port,), daemon=True).start()

    def _show(self, port: int) -> None:
        if self._window is not None:
            self._window.settled.wait(WINDOW_FIRST_S)
        show_page(port)


def show_page(port: int) -> None:
    # Not "localhost": that is tried as ::1 first, where the bridge isn't.
    address = f"http://127.0.0.1:{port}/"
    if desktop.open_page(address):
        log.info("browser_opened", address=address)
        return
    log.warning("browser_not_opened", address=address)
    desktop.tell(
        "FreeWheel is running, but no browser opened",
        f"Open this address in Firefox, Chrome or another browser:\n\n{address}",
    )


def who_listens(
    port: int, answer_s: float = ANSWER_S
) -> Literal["freewheel", "closing", "nobody", "another"]:
    """What the program on this port is: FreeWheel with its page, or something else."""
    # Not `urllib`: it would ask a proxy.
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=answer_s)
    try:
        connection.request("GET", "/")
        body = connection.getresponse().read(100_000)
    except ConnectionError:  # it has just gone, perhaps
        return "nobody"
    except (OSError, http.client.HTTPException):
        return "another"
    finally:
        connection.close()
    if not _FREEWHEEL.search(body):
        return "another"
    return "closing" if _CLOSING in body else "freewheel"


def listen(host: str, port: int) -> socket.socket | None:
    """The port, or None if FreeWheel runs there already. Waits for one that is ending."""
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    began = time.monotonic()
    patience_s = 2.0
    closing = False
    while True:
        try:
            return socket.create_server((host, port), family=family)
        except OSError as e:
            if e.errno != errno.EADDRINUSE:
                raise
        there = who_listens(port, CLOSING_ANSWER_S if closing else ANSWER_S)
        if there == "freewheel":
            return None
        if there == "closing" and not closing:
            log.info("waiting_for_the_last_one_to_close", port=port)
            closing, patience_s = True, CLOSING_S
        if (there == "another" and not closing) or time.monotonic() - began > patience_s:
            raise click.ClickException(
                f"FreeWheel needs port {port} of this computer, which another program is using. "
                "Close that program, or restart the computer, and open FreeWheel again."
            )
        time.sleep(0.2)


@click.command(params=list(server.main.params))
@click.option("--no-open", is_flag=True, help="Don't open the page in the browser.")
@click.option("--no-window", is_flag=True, help="Don't show the small window.")
@click.option(
    "--page-dir",
    type=click.Path(file_okay=False, path_type=Path),
    default=PAGE_DIR,
    help="The built page.",
)
def run(
    no_open: bool, no_window: bool, page_dir: Path, host: str, port: int, **options: Any
) -> None:
    """Run FreeWheel as an app."""
    if not (page_dir / "index.html").is_file():
        raise click.ClickException(
            f"The page is missing in {page_dir}. The file may be damaged: download it again."
        )
    # Before anything else, so that of two starts at the same time one sees the other.
    listener = listen(host, port)
    if listener is None:
        log.info("already_running", port=port)
        if not no_open:
            show_page(port)
        return

    app_version = version("freewheel")
    log_file = sys.stderr.path if isinstance(sys.stderr, LogFile) else None
    window = None if no_window else desktop.window()
    app = App(
        version=app_version,
        log_file=log_file,
        check=None if options["simulate"] else check_for_this_system(),
        window=window,
        # Can take some seconds, in which the bridge goes on.
        open_page=lambda: threading.Thread(target=show_page, args=(port,), daemon=True).start(),
    )
    page = AppPage(
        page_dir,
        app_version,
        open_browser=not no_open,
        closing=app.quitting.is_set,
        window=window,
    )
    with listener:
        server.main.callback(**options, host=host, port=port, page=page, app=app, listener=listener)


def main() -> None:
    terminal = sys.stderr if sys.stderr is not None and sys.stderr.isatty() else None
    where = ""
    try:
        sys.stderr = LogFile(default_log_path(), terminal)
        where = f"\n\nThe log is in {sys.stderr.path}"
    except OSError as e:
        print(f"No log file: {e}", file=terminal)
    server._configure_logging("-v" in sys.argv or "--verbose" in sys.argv)
    desktop.forget_the_package()
    log.info("app_started", version=version("freewheel"), system=platform.platform())
    try:
        run.main(standalone_mode=False)
    except click.UsageError as e:  # only from a terminal
        e.show()
        sys.exit(e.exit_code)
    except click.ClickException as e:
        log.error("app_failed", error=e.format_message())
        desktop.tell("FreeWheel can't start", e.format_message() + where)
        sys.exit(1)
    except click.Abort:
        sys.exit(1)
    except Exception as e:
        log.exception("app_crashed")
        desktop.tell(
            "FreeWheel has stopped because of an error",
            f"{type(e).__name__}: {e}\n\nIf a ride was on, it is saved at the next start.{where}",
        )
        sys.exit(1)
    log.info("app_ended", pid=os.getpid())


if __name__ == "__main__":
    main()
