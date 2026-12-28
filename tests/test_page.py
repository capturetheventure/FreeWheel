"""The web client from the bridge's own port, and building it before the start."""

from __future__ import annotations

import asyncio
import os
import subprocess
import urllib.error
import urllib.request
from contextlib import asynccontextmanager

import click
import pytest
import websockets
from click.testing import CliRunner

from bridge import page as page_module
from bridge import server
from bridge.page import Page, built_client
from tests.test_server import _free_port, _next_of_type, _wait_until_listening


@pytest.fixture
def dist(tmp_path):
    folder = tmp_path / "web" / "dist"
    (folder / "assets").mkdir(parents=True)
    (folder / "index.html").write_text("<html><head></head></html>")
    (folder / "assets" / "index-1a.js").write_text("ride()")
    (tmp_path / "web" / "secret.txt").write_text("secret")
    return folder


@asynccontextmanager
async def running(tmp_path, dist, origins=()):
    port = _free_port()
    task = asyncio.create_task(
        server._run_bridge(
            [], "127.0.0.1", port, origins, rides_dir=tmp_path / "rides", page=Page(dist)
        )
    )
    await _wait_until_listening(f"ws://127.0.0.1:{port}")
    try:
        yield f"127.0.0.1:{port}"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _get(url: str, **headers: str) -> tuple[int, dict, str]:
    def get():
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers)) as answer:
                return answer.status, dict(answer.headers), answer.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), e.read().decode()

    return await asyncio.to_thread(get)


async def test_page_and_websocket_share_the_port(tmp_path, dist):
    async with running(tmp_path, dist) as at:
        status, headers, body = await _get(f"http://{at}/?mock=1")
        assert (status, headers["Content-Type"]) == (200, "text/html; charset=utf-8")
        assert 'name="freewheel-bridge" content="here"' in body
        status, headers, body = await _get(f"http://{at}/assets/index-1a.js")
        assert (status, body) == (200, "ride()")
        assert headers["Content-Type"] == "text/javascript; charset=utf-8"
        async with websockets.connect(f"ws://{at}", origin=f"http://{at}") as ws:
            await _next_of_type(ws, "telemetry.state")


async def test_pictures_are_sent_as_such_on_a_system_that_knows_no_types(
    tmp_path, dist, monkeypatch
):
    monkeypatch.setattr(page_module.mimetypes, "guess_type", lambda name: (None, None))
    (dist / "assets" / "larch-pass-1a.webp").write_bytes(b"RIFF")
    async with running(tmp_path, dist) as at:
        _, headers, body = await _get(f"http://{at}/assets/larch-pass-1a.webp")
        assert (headers["Content-Type"], body) == ("image/webp", "RIFF")


async def test_a_new_build_is_there_without_a_restart(tmp_path, dist):
    async with running(tmp_path, dist) as at:
        (dist / "assets" / "index-2b.js").write_text("ride(2)")
        assert (await _get(f"http://{at}/assets/index-2b.js"))[2] == "ride(2)"


@pytest.mark.parametrize(
    "path",
    ["../secret.txt", "assets/../../secret.txt", "%2e%2e/secret.txt", "..%5csecret.txt", "assets"],
)
async def test_nothing_outside_the_client_is_served(tmp_path, dist, path):
    async with running(tmp_path, dist) as at:
        status, _, body = await _get(f"http://{at}/{path}")
        assert status == 404
        assert "secret" not in body


async def test_other_names_for_this_computer_are_refused(tmp_path, dist):
    """A page of evil.example whose name suddenly means 127.0.0.1."""
    async with running(tmp_path, dist, ("http://bike-room.lan:8765",)) as at:
        assert (await _get(f"http://{at}/", Host="evil.example"))[0] == 403
        assert (await _get(f"http://{at}/", Host="127.0.0.1.evil.example"))[0] == 403
        assert (await _get(f"http://{at}/", Host="LOCALHOST:8765"))[0] == 200
        assert (await _get(f"http://{at}/", Host="bike-room.lan:8765"))[0] == 200


class TestBuiltClient:
    @pytest.fixture
    def web(self, dist, monkeypatch):
        web = dist.parent
        (web / "src").mkdir()
        (web / "node_modules").mkdir()
        for name in ("package.json", "src/main.ts", "src/main.test.ts"):
            (web / name).write_text("")
            os.utime(web / name, (1000, 1000))
        os.utime(dist / "index.html", (2000, 2000))
        monkeypatch.setattr(page_module.shutil, "which", lambda _: "/bin/npm")
        self.builds, self.code = [], 0

        def run(command, **_):
            self.builds.append(command)
            return subprocess.CompletedProcess(command, self.code)

        monkeypatch.setattr(page_module.subprocess, "run", run)
        return web

    def test_builds_only_after_a_change(self, web):
        os.utime(web / "src" / "main.test.ts", (3000, 3000))
        assert built_client(web) == web / "dist"
        assert self.builds == []
        os.utime(web / "src" / "main.ts", (3000, 3000))
        built_client(web, build=False)
        assert self.builds == []
        built_client(web)
        assert self.builds == [["/bin/npm", "run", "build"]]

    def test_an_old_client_is_better_than_none(self, web, capsys):
        os.utime(web / "src" / "main.ts", (3000, 3000))
        self.code = 1
        assert built_client(web) == web / "dist"
        said = capsys.readouterr().err
        assert "older than its source" in said
        assert "npm --prefix web install" in said  # what an update added may be missing
        (web / "dist" / "index.html").unlink()
        with pytest.raises(click.ClickException, match="failed"):
            built_client(web)

    def test_says_what_is_missing(self, web, monkeypatch):
        (web / "dist" / "index.html").unlink()
        (web / "node_modules").rmdir()
        with pytest.raises(click.ClickException, match="npm --prefix web install"):
            built_client(web)
        monkeypatch.setattr(page_module.shutil, "which", lambda _: None)
        with pytest.raises(click.ClickException, match=r"nodejs\.org"):
            built_client(web)
        (web / "package.json").unlink()
        with pytest.raises(click.ClickException, match="freewheel-bridge"):
            built_client(web)


def test_the_one_command_takes_the_options_of_the_bridge(monkeypatch, dist):
    started = {}

    async def run_bridge(devices, host, port, origins, **options):
        started.update(options, port=port, origins=origins)

    monkeypatch.setattr(server, "_run_bridge", run_bridge)
    monkeypatch.setattr(server, "_configure_logging", lambda _: None)
    monkeypatch.setattr(page_module, "built_client", lambda *_, **__: dist)
    riders = dist / "riders.json"
    command = ["--simulate", "--no-route", "--port", "8779", "--no-keep-awake"]
    command += ["--profiles-file", str(riders)]
    result = CliRunner().invoke(page_module.main, command)
    assert result.exit_code == 0, result.output
    assert (started["port"], started["hold"]) == (8779, None)
    assert started["profiles_file"] == riders
    assert isinstance(started["page"], Page)
