"""Tests for keeping the times of climbs and laps: next to the ride, for each rider, and
all the way to a client over a real WebSocket."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from pathlib import Path

import pytest
import websockets

from bridge import server
from bridge.records import Effort
from bridge.rides import RideLibrary
from bridge.route_library import RouteLibrary
from bridge.session import RideOwner
from bridge.state import FusedState
from routes import load_route
from sensors.sim_rider import SimulatedRider
from tests.test_rides import save_ride
from tests.test_rides_desk import Client, rides_dir  # noqa: F401 (fixture)
from tests.test_server import _free_port, _wait_until_listening

START = 1_766_000_000
LAP = Effort("lap", "Lap 1", 1, 0.0, 3000.0, 0.0, 300.0, (100.0, 200.0, 300.0), is_record=True)
CLIMB = Effort("climb", "The climb", 1, 1000.0, 1000.0, 90.0, 120.0, (60.0, 120.0), paused=True)


@pytest.fixture
def library(tmp_path) -> RideLibrary:
    return RideLibrary(tmp_path)


def gpx() -> bytes:
    """1.6 km from west to east, with 600 m at 5 % after the first 500."""
    points = "".join(
        f'<trkpt lat="0" lon="{m / 111_319.5:.7f}">'
        f"<ele>{min(max(m - 500, 0), 600) * 0.05:.2f}</ele></trkpt>"
        for m in range(0, 1601, 20)
    )
    return f"<gpx><trk><name>Hill</name><trkseg>{points}</trkseg></trk></gpx>".encode()


@pytest.fixture
def hill(tmp_path):
    path = tmp_path / "hill.gpx"
    path.write_bytes(gpx())
    return load_route(path)


class TestNextToTheRide:
    def saved(self, library, hill, *efforts, rider="anna", day=0, **more) -> str:
        ride_id = save_ride(library.directory, START + day * 86400)
        library.begin(ride_id, None, hill, rider=RideOwner(rider, rider.title()), **more)
        library.keep_efforts(ride_id, list(efforts))
        library.finish(ride_id, keep=True)
        return ride_id

    def test_comes_back_as_it_was(self, library, hill):
        ride_id = self.saved(library, hill, LAP, CLIMB)
        again = RideLibrary(library.directory)
        [ridden] = again.ridden_roads(simulated=False)
        assert (ridden.ride_id, ridden.profile_id) == (ride_id, "anna")
        assert (ridden.road, ridden.efforts) == (hill.fingerprint, (LAP, CLIMB))
        lap, climb = again.get(ride_id).efforts
        assert (lap.time_s, lap.counts, lap.is_record) == (300.0, True, True)
        assert (climb.paused, climb.counts) == (True, False)

    def test_a_deleted_ride_takes_them_along(self, library, hill):
        first, second = (self.saved(library, hill, LAP, day=day) for day in (0, 1))
        assert len(library.ridden_roads(simulated=False)) == 2
        (library.directory / f"{first}.fit").unlink()
        assert [r.ride_id for r in library.ridden_roads(simulated=False)] == [second]

    def test_simulated_rides_stay_among_themselves(self, library, hill):
        real = self.saved(library, hill, LAP)
        simulated = self.saved(library, hill, LAP, day=1, simulated=True)
        assert [r.ride_id for r in library.ridden_roads(simulated=False)] == [real]
        assert [r.ride_id for r in library.ridden_roads(simulated=True)] == [simulated]

    def test_files_from_before_have_none(self, library):
        ride_id = save_ride(library.directory, START)
        details = library.directory / f"{ride_id}.json"
        old = {"version": 1, "label": "Old", "profile_id": "anna", "route_name": "Hill"}
        details.write_text(json.dumps(old))
        assert library.ridden_roads(simulated=False) == []
        ride = library.get(ride_id)
        assert (ride.label, ride.route_name, ride.efforts) == ("Old", "Hill", [])
        assert json.loads(details.read_text()) == old

    def test_what_makes_no_sense_costs_only_itself(self, library, hill):
        ride_id = self.saved(library, hill, LAP, CLIMB)
        path = library.directory / f"{ride_id}.json"
        details = json.loads(path.read_text())
        lap, climb = details["efforts"]
        details["efforts"] = [
            climb | {"kind": "sprint"},
            climb | {"splits_s": []},
            climb | {"time_s": -1},
            "?",
            lap | {"from_a_newer_version": 1},
        ]
        details["also_new"] = True
        path.write_text(json.dumps(details))
        [ridden] = library.ridden_roads(simulated=False)
        assert ridden.efforts == (LAP,)
        assert len(library.get(ride_id).efforts) == 1

        path.write_text(json.dumps(details | {"efforts": "none"}))
        assert library.ridden_roads(simulated=False) == []
        assert library.get(ride_id).route_name == "Hill"

    def test_a_file_out_of_reach_during_the_ride_costs_nothing(self, library, hill, monkeypatch):
        ride_id = save_ride(library.directory, START)

        def refuse(self, *args) -> None:
            raise PermissionError(13, "in use")

        with monkeypatch.context() as broken:
            broken.setattr(Path, "write_bytes", refuse)
            library.begin(ride_id, "Tuesday", hill, rider=RideOwner("anna", "Anna"))
        with monkeypatch.context() as broken:
            broken.setattr(Path, "read_bytes", refuse)
            library.keep_efforts(ride_id, [LAP])
        library.finish(ride_id, keep=True)
        [ridden] = library.ridden_roads(simulated=False)
        assert (ridden.profile_id, ridden.efforts) == ("anna", (LAP,))
        assert library.get(ride_id).label == "Tuesday"

    def test_a_name_given_later_changes_nothing(self, library, hill):
        ride_id = self.saved(library, hill, LAP)
        library.set_label(ride_id, "Tuesday")
        [ridden] = library.ridden_roads(simulated=False)
        assert ridden.efforts == (LAP,)


@pytest.fixture
async def start(monkeypatch, tmp_path, rides_dir):  # noqa: F811
    """Starts bridges on the hill where everybody rides `pace[0]` m/s, far faster than
    the clock. Each stands still at `stop_at[0]` metres until it is told to go on."""
    pace, stop_at = [10.0], [float("inf")]

    def advance(self, now=None) -> None:
        if not self.paused and self.distance_m < stop_at[0]:
            self.ride_time_s += 2.0
            self.distance_m += pace[0] * 2.0

    monkeypatch.setattr(FusedState, "advance", advance)
    tasks = []
    (tmp_path / "routes").mkdir()
    (tmp_path / "routes" / "hill.gpx").write_bytes(gpx())

    async def bridge(**options) -> str:
        port = _free_port()
        library = RouteLibrary(tmp_path / "routes")
        tasks.append(
            asyncio.create_task(
                server._run_bridge(
                    [],
                    "127.0.0.1",
                    port,
                    rides_dir=rides_dir,
                    routes=library,
                    route=library.load("own:hill"),
                    profiles_file=tmp_path / "profiles.json",
                    **options,
                )
            )
        )
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        return url

    bridge.pace, bridge.stop_at = pace, stop_at
    yield bridge
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def ride(client: Client, profile_id: str | None, **stop) -> list[dict]:
    """From one end to the other. Returns the efforts in the summary."""
    await client.send(
        "session.start", rider_mass_kg=75, bike_mass_kg=8, label=None, profile_id=profile_id
    )
    await client.next("efforts.state", lambda e: any(f["kind"] == "lap" for f in e["finished"]))
    await client.send("session.stop", **stop)
    efforts = (await client.next("session.summary"))["efforts"]
    assert [e["kind"] for e in efforts] == ["climb", "lap"]
    return efforts


async def add_rider(client: Client, name: str) -> str:
    await client.send("profiles.add", name=name)
    return (await client.next("profiles.added"))["profile_id"]


class TestOverTheWire:
    async def test_records_of_two_riders(self, start):
        url = await start()
        async with websockets.connect(url, max_size=None) as ws:
            client = Client(ws)
            [climb] = (await client.next("route.loaded"))["climbs"]
            assert climb["name"] == "The climb"
            assert climb["start_m"] == pytest.approx(500, abs=30)
            assert (await client.next("records.list"))["laps"] == []
            anna, tom = await add_rider(client, "Anna"), await add_rider(client, "Tom")

            up, whole = await ride(client, anna)
            assert (up["kind"], whole["kind"]) == ("climb", "lap")
            assert up["time_s"] == pytest.approx(climb["length_m"] / 10, abs=0.1)
            assert whole["time_s"] == pytest.approx(160, abs=0.5)
            assert (up["is_record"], up["best_s"]) == (whole["is_record"], None) == (True, None)
            assert (await client.next("rides.updated"))["efforts"] == [up, whole]
            [best] = (await client.next("records.list"))["laps"]
            assert (best["route_id"], best["profile_id"]) == ("own:hill", anna)
            assert best["time_s"] == whole["time_s"]

            start.pace[0] = 9.0
            slower = await ride(client, anna)
            assert [e["is_record"] for e in slower] == [False, False]
            assert [e["best_s"] for e in slower] == [up["time_s"], whole["time_s"]]
            assert all(e["is_record"] for e in await ride(client, tom))
            assert not any(e["is_record"] for e in await ride(client, None))

            start.pace[0] = 11.0
            # Discarded: it was fast, but it is gone.
            assert not any(e["is_record"] for e in await ride(client, anna, save=False))
            assert all(e["is_record"] for e in await ride(client, anna))
            laps = await client.next(
                "records.list", lambda r: any(b["time_s"] < 150 for b in r["laps"])
            )
            assert {lap["profile_id"] for lap in laps["laps"]} == {anna, tom}

    async def test_a_climb_on_the_way_and_a_client_that_comes_later(self, start):
        url = await start()
        async with websockets.connect(url, max_size=None) as ws:
            client = Client(ws)
            anna = await add_rider(client, "Anna")
            await ride(client, anna)
            start.pace[0], start.stop_at[0] = 8.0, 1000.0
            await client.send("session.start", rider_mass_kg=75, bike_mass_kg=8, profile_id=anna)
            await client.next("telemetry.state", lambda t: t["ride_id"] and t["distance_m"] >= 1000)
            await client.send("session.pause")
            await client.next(
                "efforts.state", lambda e: e["under_way"][1:] and climbing(e)["paused"]
            )
            async with websockets.connect(url, max_size=None) as other:
                state = await Client(other).next("efforts.state")
            assert climbing(state)["climb"] == 0
            assert climbing(state)["behind_s"] == pytest.approx(12, abs=2)
            assert [best is not None for best in state["climb_bests_s"]] == [True]
            assert state["lap_best_s"] == pytest.approx(160, abs=0.5)

            start.stop_at[0] = float("inf")
            await client.send("session.resume")
            ended = await client.next("efforts.state", lambda e: e["finished"])
            assert ended["finished"][0]["counts"] is False

            # Another ride starts from nothing.
            await client.send("session.stop")
            await client.next("efforts.state", lambda e: not e["under_way"])

    async def test_a_simulated_rider_sets_no_real_records(self, start):
        url = await start(simulated_rider=SimulatedRider(seed=1, warmup_s=0))
        async with websockets.connect(url, max_size=None) as ws:
            client = Client(ws)
            anna = await add_rider(client, "Anna")
            assert all(e["is_record"] for e in await ride(client, anna))
            assert (await client.next("records.list"))["laps"]
        async with websockets.connect(await start(), max_size=None) as ws:
            assert (await Client(ws).next("records.list"))["laps"] == []


def climbing(state: dict) -> dict:
    return next(e for e in state["under_way"] if e["kind"] == "climb")


def test_an_effort_that_is_faster_is_the_best(library, hill):
    from bridge.records import best_lap

    rides = TestNextToTheRide()
    rides.saved(library, hill, LAP)
    rides.saved(library, hill, replace(LAP, time_s=290.0), day=1)
    rides.saved(library, hill, replace(LAP, time_s=200.0), day=2, rider="tom")
    best = best_lap(hill.fingerprint, "anna", library.ridden_roads(simulated=False))
    assert best.time_s == 290.0
