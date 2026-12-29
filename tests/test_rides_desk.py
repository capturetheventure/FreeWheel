"""Tests for the `rides.*` messages, over a real WebSocket."""

from __future__ import annotations

import asyncio
import base64
import io
import json

import fitdecode
import pytest
import websockets

from bridge import server
from bridge.messages import parse_any
from recording import read_totals
from routes import DEMO_ROUTE_PATH, load_route
from tests.test_rides import jpeg
from tests.test_server import _free_port, _msg, _wait_until_listening


class Client:
    """A WebSocket client that skips what it isn't waiting for."""

    def __init__(self, ws) -> None:
        self.ws = ws

    async def send(self, type_: str, **data) -> None:
        await self.ws.send(_msg(type_, data))

    async def next(self, type_: str, where=lambda data: True) -> dict:
        async with asyncio.timeout(8):
            while True:
                raw = await self.ws.recv()
                parse_any(raw)
                msg = json.loads(raw)
                if msg["type"] == type_ and where(msg["data"]):
                    return msg["data"]

    async def next_answer(self, after: str | None = None) -> str:
        """The type of the next message that isn't there to keep everybody up to date."""
        ongoing = ("telemetry.state", "efforts.state", "records.list", "ghosts.list")
        if after is not None:
            await self.next(after)
        async with asyncio.timeout(8):
            while (type_ := json.loads(await self.ws.recv())["type"]) in ongoing:
                pass
        return type_

    async def start_ride(self, label: str | None = None) -> str:
        await self.send("session.start", rider_mass_kg=75, bike_mass_kg=8, label=label)
        return (await self.next("telemetry.state", lambda t: t["ride_id"]))["ride_id"]


@pytest.fixture
def rides_dir(tmp_path):
    path = tmp_path / "rides"
    path.mkdir()
    return path


@pytest.fixture
async def connect(rides_dir):
    """Runs a bridge; call it for a connection."""
    port = _free_port()
    route = load_route(DEMO_ROUTE_PATH)
    task = asyncio.create_task(
        server._run_bridge([], "127.0.0.1", port, rides_dir=rides_dir, route=route)
    )
    url = f"ws://127.0.0.1:{port}"
    await _wait_until_listening(url)
    yield lambda: websockets.connect(url, max_size=None)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_ride_and_its_pictures(connect):
    async with connect() as ws:
        client = Client(ws)
        ride_id = await client.start_ride("Köln, <Tuesday>")
        image = base64.b64encode(jpeg()).decode()
        add = {"ride_id": ride_id, "image": image}
        await client.send("rides.add_screenshot", moment="start", **add)
        await client.send("rides.add_screenshot", moment="start", ride_id="x", image=image)
        assert "ride in progress" in (await client.next("error"))["message"]
        await client.send(
            "rides.add_screenshot", moment="start", ride_id=ride_id, image="not base64!"
        )
        assert "base64" in (await client.next("error"))["message"]
        await client.send("rides.add_screenshot", moment="selfie", **add)
        assert (await client.next("error"))["code"] == "validation"

        await client.send("session.stop")
        assert (await client.next("session.summary"))["ride_id"] == ride_id
        await client.send("rides.add_screenshot", moment="finish", **add)
        ride = await client.next("rides.updated", lambda r: len(r["screenshots"]) == 2)
        assert [s["moment"] for s in ride["screenshots"]] == ["start", "finish"]
        assert ride["label"] == "Köln, <Tuesday>"
        assert ride["route_name"] == load_route(DEMO_ROUTE_PATH).name
        await client.send("rides.get_screenshot", ride_id=ride_id, moment="start")
        assert (await client.next("rides.screenshot"))["image"] == image
        await client.send("rides.get_screenshot", ride_id=ride_id, moment="highest")
        assert (await client.next("error"))["ref_type"] == "rides.get_screenshot"
        assert (await client.next("telemetry.state"))["ride_id"] is None


async def test_a_saved_ride_gets_a_name(connect, rides_dir):
    async with connect() as ws:
        client = Client(ws)
        ride_id = await client.start_ride()
        # Not before there is a file.
        await client.send("rides.set_label", ride_id=ride_id, label="Early")
        assert (await client.next("error"))["ref_type"] == "rides.set_label"
        await client.send("session.stop")
        ride = await client.next("rides.updated")
        assert ride["label"] is None
        await client.send("rides.set_label", ride_id=ride_id, label="  Köln, <Tuesday> ")
        named = await client.next("rides.updated")
        assert named == ride | {"label": "Köln, <Tuesday>"}  # and nothing else has changed
        await client.send("rides.set_label", ride_id=ride_id, label=" ")
        assert (await client.next("rides.updated"))["label"] is None
        await client.send("rides.set_label", ride_id="../" + ride_id, label="Out")
        assert "rides folder" in (await client.next("error"))["message"]


async def test_discarded_ride_leaves_nothing(connect, rides_dir):
    async with connect() as ws:
        client = Client(ws)
        ride_id = await client.start_ride()
        image = base64.b64encode(jpeg()).decode()
        await client.send("rides.add_screenshot", ride_id=ride_id, moment="start", image=image)
        await client.send("session.stop", save=False)
        assert (await client.next("session.summary"))["ride_id"] is None
        await client.send("rides.get_list")
        assert (await client.next("rides.list"))["rides"] == []
    assert list(rides_dir.iterdir()) == []


async def test_missed_summary_can_be_looked_up(connect, rides_dir):
    async with connect() as ws:
        client = Client(ws)
        ride_id = await client.start_ride("Missed")
        await client.send("session.stop")
        await client.next("session.summary")
    async with connect() as ws:
        late = Client(ws)
        await late.send("rides.get_list", limit=1)
        [ride] = (await late.next("rides.list"))["rides"]
        assert (ride["id"], ride["label"]) == (ride_id, "Missed")
        assert read_totals((rides_dir / f"{ride_id}.fit").read_bytes())


async def test_download_of_the_fit_file(connect, rides_dir):
    async with connect() as ws, connect() as other_ws:
        client, other = Client(ws), Client(other_ws)
        ride_id = await client.start_ride("Köln, Tuesday")
        await client.send("rides.get_file", ride_id=ride_id)  # not saved yet
        error = await client.next("error")
        assert (error["code"], error["ref_type"]) == ("not_ready", "rides.get_file")
        await client.send("session.stop")
        path = (await client.next("session.summary"))["file_path"]

        await client.send("rides.get_file", ride_id=ride_id)
        file = await client.next("rides.file")
        assert (file["ride_id"], file["file_name"]) == (ride_id, f"{ride_id}.fit")
        content = base64.b64decode(file["content"], validate=True)
        assert content == (rides_dir / f"{ride_id}.fit").read_bytes()
        assert path == str(rides_dir / f"{ride_id}.fit")
        with fitdecode.FitReader(io.BytesIO(content), check_crc=fitdecode.CrcCheck.RAISE) as fit:
            names = [f.name for f in fit if isinstance(f, fitdecode.FitDataMessage)]
        assert names[0] == "file_id"
        assert {"record", "session", "activity"} <= set(names)

        # Only the client that asked gets it.
        await other.send("rides.get_list")
        assert await other.next_answer(after="session.summary") == "rides.updated"
        assert await other.next_answer() == "rides.list"

        (rides_dir / f"{ride_id}.fit").unlink()
        for gone in (ride_id, "../rides/" + ride_id, "nonsense"):
            await client.send("rides.get_file", ride_id=gone)
            error = await client.next("error")
            assert (error["code"], error["ref_type"]) == ("not_ready", "rides.get_file")
            assert "isn't in the rides folder any more" in error["message"]


async def test_messages_of_an_older_page_are_turned_down(connect):
    # Uploading to Strava is gone from the protocol. A page from before that
    # can still ask, and gets an answer it knows.
    asked = {
        "strava.connect": {"client_id": "1", "client_secret": "hush"},
        "strava.disconnect": {"forget_app": False},
        "strava.set_auto_upload": {"enabled": True},
        "strava.upload": {"ride_id": "x"},
    }
    async with connect() as ws:
        client = Client(ws)
        for type_, data in asked.items():
            await client.send(type_, **data)
            error = await client.next("error")
            assert (error["code"], error["ref_type"]) == ("unknown_type", type_)
            assert "hush" not in error["message"]
        await client.next("telemetry.state")
