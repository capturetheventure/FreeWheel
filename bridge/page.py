"""The web client, served from the bridge's own port, and the one command that
starts both: `freewheel`.

    uv run freewheel               # as `freewheel-bridge`, with the page
    uv run freewheel --simulate    # takes all of its options

Only files found in the folder of the built client are served, by their exact
names, so no path leads out of it.
"""

from __future__ import annotations

import mimetypes
import re
import shutil
import subprocess
import webbrowser
from http import HTTPStatus
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import click
from websockets.datastructures import Headers
from websockets.http11 import Request, Response

from bridge import server

WEB_DIR = Path(__file__).resolve().parent.parent / "web"

# What the client is built from. Tests are left out: they change nothing.
_SOURCES = ("index.html", "package.json", "vite.config.ts", "tsconfig.json", "public", "src")

# Tells the page that its bridge is where it came from (`web/src/net/whichBridge.ts`).
_MARK = b'<meta name="freewheel-bridge" content="here" />'

# A site that has its own name point to this machine must not get to see the
# page as its own. The WebSocket has its own check, by `Origin`.
_LOOPBACK_HOST = re.compile(r"(localhost|127\.0\.0\.1|\[::1\])(:\d+)?", re.IGNORECASE)

# Python asks the Windows registry, where any program may have changed these.
_TYPES = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    # Python learns these from the system, and not every system has them.
    ".webp": "image/webp",
    ".woff2": "font/woff2",
}


class Page:
    """The built client in `folder`."""

    def __init__(self, folder: Path, *, open_browser: bool = False, marks: bytes = b"") -> None:
        """`marks` are more tags for the head of the page."""
        self._folder = folder
        self._open_browser = open_browser
        self._marks = _MARK + marks

    def announce(self, port: int) -> None:
        # Not "localhost": that is tried as ::1 first, where the bridge isn't.
        address = f"http://127.0.0.1:{port}/"
        click.secho(f"\nFreeWheel is ready. Open {address} in your browser.", bold=True, err=True)
        click.echo("Stop it with Ctrl+C.\n", err=True)
        if self._open_browser:
            webbrowser.open(address)

    def respond(self, request: Request, extra_origins: tuple[str, ...] = ()) -> Response | None:
        """The answer to a browser that wants a file, None for a WebSocket."""
        if "websocket" in ",".join(request.headers.get_all("Upgrade")).lower():
            return None
        hosts = request.headers.get_all("Host")
        allowed = {urlsplit(origin).netloc.lower() for origin in extra_origins}
        if len(hosts) != 1 or not (
            _LOOPBACK_HOST.fullmatch(hosts[0]) or hosts[0].lower() in allowed
        ):
            return _response(HTTPStatus.FORBIDDEN, b"Not from this address.\n")
        path = request.path.partition("?")[0]
        file = self._find("/index.html" if path == "/" else path)
        if file is None:
            return _response(HTTPStatus.NOT_FOUND, b"Not found.\n")
        body = file.read_bytes()
        if file.name == "index.html":
            body = body.replace(b"<head>", b"<head>\n    " + self._marks, 1)
        kind = _TYPES.get(file.suffix) or mimetypes.guess_type(file.name)[0]
        # The names of the assets change with their content.
        cache = "max-age=31536000, immutable" if path.startswith("/assets/") else "no-cache"
        return _response(HTTPStatus.OK, body, kind or "application/octet-stream", cache)

    def _find(self, path: str) -> Path | None:
        # Looked up each time, as the client may be built anew meanwhile.
        for file in self._folder.rglob("*"):
            if "/" + file.relative_to(self._folder).as_posix() == path and file.is_file():
                return file
        return None


def _response(
    status: HTTPStatus, body: bytes, kind: str = "text/plain", cache: str = "no-store"
) -> Response:
    headers = Headers(
        {
            "Content-Type": f"{kind}; charset=utf-8" if kind.startswith("text/") else kind,
            "Content-Length": str(len(body)),
            "Cache-Control": cache,
            "X-Content-Type-Options": "nosniff",
            # Nobody else's page gets to show this one and lead clicks onto it.
            "Content-Security-Policy": "frame-ancestors 'none'",
            "Connection": "close",
        }
    )
    return Response(status.value, status.phrase, headers, body)


def built_client(web: Path, *, build: bool = True) -> Path:
    """The folder of the built client, which is built first if it is missing or
    older than what it is made from."""
    dist = web / "dist"
    index = dist / "index.html"
    if not (web / "package.json").is_file():
        raise click.ClickException(
            f"There is no web client in {web}. Run this from the FreeWheel folder, or use "
            "freewheel-bridge, which needs none."
        )
    if index.is_file() and (not build or _newest(web) <= index.stat().st_mtime):
        return dist

    npm = shutil.which("npm")
    if not build:
        problem = "It has never been built."
    elif npm is None:
        problem = "Building it needs Node 22.12 or newer, from https://nodejs.org."
    elif not (web / "node_modules").is_dir():
        problem = "Install what it needs first, once:\n\n    npm --prefix web install\n"
    else:
        click.echo(
            "Building the web client. This takes a moment, and only after changes.", err=True
        )
        # By its full path: on Windows it is `npm.cmd`.
        if (
            subprocess.run([npm, "run", "build"], cwd=web, stdout=subprocess.DEVNULL).returncode
            == 0
        ):
            return dist
        problem = (
            "Building it failed, see above. After an update of FreeWheel, it may need "
            "something new:\n\n    npm --prefix web install\n"
        )
    if index.is_file():
        click.secho(f"The web client is older than its source. {problem}", fg="yellow", err=True)
        return dist
    raise click.ClickException(f"The web client isn't there yet. {problem}")


def _newest(web: Path) -> float:
    files = [
        file
        for name in _SOURCES
        for file in ((web / name).rglob("*") if (web / name).is_dir() else [web / name])
        if file.is_file() and ".test." not in file.name
    ]
    return max((file.stat().st_mtime for file in files), default=0.0)


@click.command(params=list(server.main.params))
@click.option("--open", "open_browser", is_flag=True, help="Open the page in the browser.")
@click.option("--no-build", is_flag=True, help="Serve the client as it was last built.")
def main(open_browser: bool, no_build: bool, **options: Any) -> None:
    """Run FreeWheel: the bridge and the page, in one."""
    dist = built_client(WEB_DIR, build=not no_build)
    server.main.callback(**options, page=Page(dist, open_browser=open_browser))
