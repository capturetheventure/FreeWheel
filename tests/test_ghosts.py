"""Tests for the ghost: which ride it is, reading its way from a FIT file, and all the way
to a client over a real WebSocket."""

from __future__ import annotations

import random
import struct
from dataclasses import replace

import pytest
import websockets

from bridge.ghost_desk import _track_data
from bridge.ghosts import BEST, OFF, PastRide, best_first, first_lap, in_order_of_choice
from bridge.records import Effort
from bridge.session import RideOwner, RideSession
from bridge.state import FusedState
from recording import NotARideError, Sample, Track, read_totals, read_track
from recording.fit import encode
from routes import road_length_m, same_road
from sensors.sim_rider import SimulatedRider
from tests.test_records_desk import (  # noqa: F401 (fixtures)
    LAP,
    START,
    add_rider,
    hill,
    library,
    ride,
    start,
)
from tests.test_rides import save_ride
from tests.test_rides_desk import Client, rides_dir  # noqa: F401 (fixture)


def past(ride_id: str, distance_m: float = 3000.0, lap_s: float | None = None) -> PastRide:
    return PastRide(ride_id, "anna", "line 1", START, 600.0, distance_m, lap_s)


class TestChoice:
    def test_the_fastest_first_lap_wins_over_the_longest_ride(self):
        rides = [past("far", 9000), past("slow", 5000, 700.0), past("fast", 4000, 650.0)]
        assert [r.ride_id for r in best_first(rides)] == ["fast", "slow", "far"]

    def test_without_a_lap_the_one_that_got_furthest(self):
        rides = [past("a", 2000), past("b", 2500), past("try", 80)]
        assert [r.ride_id for r in best_first(rides)] == ["b", "a"]

    def test_a_lap_on_a_very_short_road_is_enough(self):
        assert best_first([past("a", 300, 40.0)])

    def test_only_the_first_lap_and_only_if_it_counts(self):
        second = replace(LAP, lap=2, time_s=200.0)
        rested = replace(LAP, stopped_s=200.0, paused=True)
        climb = Effort("climb", "Up", 1, 0.0, 100.0, 0.0, 30.0, (30.0,))
        assert first_lap([climb, LAP, second]) == LAP.time_s
        assert first_lap([climb, rested, second]) is None

    def test_what_the_rider_chose(self):
        rides = [past("a", 2000), past("b", 2500), past("c", 2200)]

        def order(choice: str) -> list[str]:
            return [r.ride_id for r in in_order_of_choice(choice, rides)]

        assert order(OFF) == []
        assert order(BEST) == ["b", "c", "a"]
        assert order("a") == ["a", "b", "c"]
        # Deleted since, or from another road.
        assert order("gone") == order("../../etc/passwd") == ["b", "c", "a"]


def recorded(tmp_path, pauses: dict[int, float], seconds: float, seed: int = 1):
    """Rides through the real session at 20 Hz with a clock that isn't quite even. Returns
    the file's bytes, and where the rider was at every whole second of riding."""
    rng = random.Random(seed)
    state = FusedState()
    session = RideSession(state, tmp_path)
    wall, now = START + rng.random(), 0.0
    state.advance(now)
    session.start(75, 8, now=now, wall_s=wall)
    truth = [0.0]
    pauses = dict(pauses)
    while state.ride_time_s < seconds:
        step = 0.05 + rng.uniform(-0.01, 0.01)
        now, wall = now + step, wall + step
        state.ride_time_s += step
        state.speed_mps = 8 + 3 * (int(state.ride_time_s) // 30 % 2)
        state.distance_m += state.speed_mps * step
        session.tick(now=now, wall_s=wall)
        while len(truth) <= state.ride_time_s:
            truth.append(state.distance_m)
        due = [at for at in pauses if state.ride_time_s >= at]
        for at in due:
            session.pause(now=now, wall_s=wall)
            wall, now = wall + pauses.pop(at), now + 1
            session.resume()
    ride = session.stop(now=now, wall_s=wall)
    return ride.path.read_bytes(), truth


class TestTrack:
    def test_every_second_of_a_ride(self, tmp_path):
        data, truth = recorded(tmp_path, {}, 300.4)
        track = read_track(data)
        assert len(track.distance_m) == len(track.cadence_rpm) == len(track.power_w) == 301
        assert track.distance_m == pytest.approx(truth, abs=1.5)

    @pytest.mark.parametrize("seed", range(8))
    def test_pauses_dont_show(self, tmp_path, seed):
        pauses = {20.5: 40.0, 61.2: 3.0, 100.0: 1.1, 140.9: 3600.0, 141.3: 9.0, 220.7: 25.0}
        data, truth = recorded(tmp_path, pauses, 300.4, seed)
        track = read_track(data)
        assert len(track.distance_m) == pytest.approx(301, abs=1)
        # Within a fifth of a second, although the file only has whole ones.
        for ghost, rider in zip(track.distance_m, truth, strict=False):
            assert ghost == pytest.approx(rider, abs=2.2)
        assert read_totals(data).duration_s == pytest.approx(300.4, abs=0.1)

    def test_cadence_and_power_come_along(self):
        ride = [Sample(START + i, float(i), 100 + i, 80 + i, 8.0, 8.0 * i) for i in range(10)]
        track = read_track(encode(ride))
        assert track.power_w == [100 + i for i in range(10)]
        assert track.cadence_rpm == [80 + i for i in range(10)]

    def test_a_clock_that_jumps_doesnt_fill_the_memory(self):
        ride = [Sample(START + i * 100_000_000, float(i), 100, 80, 0.0, 8.0 * i) for i in range(5)]
        assert len(read_track(encode(ride)).distance_m) <= 24 * 3600 + 1

    def test_damaged_files(self, tmp_path):
        data, _ = recorded(tmp_path, {20.0: 30.0}, 60)
        for broken in (b"", b"hello", data[:12], data[:700], data[:14] + b"\xff" * 400):
            with pytest.raises(NotARideError):
                read_track(broken)
        rng = random.Random(3)
        for _ in range(300):
            spoiled = bytearray(data)
            for _ in range(rng.randint(1, 20)):
                spoiled[rng.randrange(len(spoiled))] = rng.randrange(256)
            try:
                track = read_track(bytes(spoiled))
            except NotARideError:
                continue
            assert track.distance_m == sorted(track.distance_m)

    def test_from_another_program(self):
        """Big-endian, every few seconds, no speed, and a developer's field."""
        definition = struct.pack(">BBBHB", 0x60, 0, 1, 20, 2) + bytes(
            (253, 4, 0x86, 5, 4, 0x86, 1, 0, 2, 0)
        )
        body = definition + b"".join(
            struct.pack(">BIIH", 0, 1000 + 5 * i, 4000 * i, 7) for i in range(5)
        )
        data = struct.pack("<BBHI4sH", 14, 16, 2100, len(body), b".FIT", 0) + body + b"\0\0"
        track = read_track(data)
        assert len(track.distance_m) == 21
        assert track.distance_m[10] == pytest.approx(80)
        assert set(track.cadence_rpm) == {0.0}


class TestLibrary:
    def saved(self, library, hill, day=0, *efforts, rider="anna", **more) -> str:  # noqa: F811
        ride_id = save_ride(library.directory, START + day * 86400)
        library.begin(ride_id, None, hill, rider=RideOwner(rider, rider.title()), **more)
        if efforts:
            library.keep_efforts(ride_id, list(efforts))
        library.finish(ride_id, keep=True)
        return ride_id

    def test_rides_without_a_lap_too_but_no_others(self, library, hill):  # noqa: F811
        short, lap = self.saved(library, hill), self.saved(library, hill, 1, LAP)
        self.saved(library, hill, 2, rider="tom")
        self.saved(library, hill, 3, simulated=True)
        save_ride(library.directory, START + 4 * 86400)  # nobody knows whose, or where
        damaged = self.saved(library, hill, 5)
        (library.directory / f"{damaged}.fit").write_bytes(b"?")
        road = hill.fingerprint
        found = library.past_rides(road, simulated=False, profile_id="anna")
        assert {r.ride_id: r.lap_s for r in found} == {short: None, lap: 300.0}
        assert len(library.past_rides(road, simulated=False)) == 3
        assert len(library.past_rides(road, simulated=True)) == 1
        assert library.past_rides("line 9: 0 0 0", simulated=False) == []
        # Records don't need to know about them.
        assert [r.ride_id for r in library.ridden_roads(simulated=False)] == [lap]

    def test_the_length_of_a_road(self, hill):  # noqa: F811
        assert road_length_m(hill.fingerprint) == pytest.approx(1600, abs=2)
        assert road_length_m("?") is None

    def test_it_doesnt_drift_when_the_road_came_out_longer_since(self, hill):  # noqa: F811
        kind, points = hill.fingerprint.split(":")
        shorter = f"{kind.split()[0]} {hill.total_distance_m - 16:.0f}:{points}"
        assert same_road(shorter, hill.fingerprint)
        then = road_length_m(shorter)
        laps = Track([0.0, then, 5 * then], [0.0] * 3, [0.0] * 3)
        there = _track_data(replace(past("a"), road=shorter), laps, hill).distance_m
        assert there == pytest.approx([0, hill.total_distance_m, 5 * hill.total_distance_m])
        same = _track_data(replace(past("a"), road=hill.fingerprint), laps, hill).distance_m
        assert same == pytest.approx(laps.distance_m)


async def begin(client: Client, rider: str | None) -> None:
    await client.send("session.start", rider_mass_kg=75, bike_mass_kg=8, profile_id=rider)


class TestOverTheWire:
    async def test_the_best_ride_rides_along(self, start):  # noqa: F811
        url = await start()
        async with websockets.connect(url, max_size=None) as ws:
            client = Client(ws)
            assert (await client.next("ghosts.list")) == {"route_id": "own:hill", "rides": []}
            anna = await add_rider(client, "Anna")
            await ride(client, anna)
            [first] = (await client.next("ghosts.list", lambda g: g["rides"]))["rides"]
            assert (first["profile_id"], first["best"]) == (anna, True)
            assert first["lap_s"] == pytest.approx(160, abs=0.5)

            start.pace[0] = 9.0
            await ride(client, anna)
            both = (await client.next("ghosts.list", lambda g: len(g["rides"]) == 2))["rides"]
            assert both[0] == first
            assert both[1]["best"] is False

            await begin(client, anna)
            loaded = await client.next("ghost.loaded")
            ghost = loaded["ghost"]
            assert ghost["ride_id"] == first["ride_id"]
            assert len(ghost["distance_m"]) == len(ghost["cadence_rpm"]) == len(ghost["power_w"])
            assert ghost["distance_m"][0] == 0

            # Whoever reloads the page gets it again.
            async with websockets.connect(url, max_size=None) as other:
                again = Client(other)
                assert (await again.next("ghosts.list"))["rides"] == both
                assert await again.next("ghost.loaded") == loaded

            # Another choice counts at once, and so does none.
            slow = both[1]["ride_id"]
            await client.send("profiles.change", profile_id=anna, ghost=slow)
            assert (await client.next("ghost.loaded"))["ghost"]["ride_id"] == slow
            await client.send("profiles.change", profile_id=anna, ghost="off")
            assert await client.next("ghost.loaded") == {
                "for_ride": loaded["for_ride"],
                "ghost": None,
            }
            await client.send("session.stop", save=False)
            await client.next("session.summary")

            # Nor is it there for whoever connects between two rides.
            async with websockets.connect(url, max_size=None) as other:
                again = Client(other)
                assert await again.next_answer("ghosts.list") == "workout.state"

    async def test_nobody_races_somebody_else(self, start):  # noqa: F811
        async with websockets.connect(await start(), max_size=None) as ws:
            client = Client(ws)
            anna, tom = await add_rider(client, "Anna"), await add_rider(client, "Tom")
            await ride(client, anna)
            await client.next("ghosts.list", lambda g: g["rides"])
            for rider in (tom, None):
                await begin(client, rider)
                await client.next("telemetry.state", lambda t: t["ride_id"])
                await client.send("session.stop", save=False)
                # Only what is there to keep everybody up to date, and no ghost.
                assert await client.next_answer() == "session.summary"

    async def test_simulated_rides_only_race_each_other(self, start):  # noqa: F811
        url = await start(simulated_rider=SimulatedRider(seed=1, warmup_s=0))
        async with websockets.connect(url, max_size=None) as ws:
            client = Client(ws)
            await ride(client, await add_rider(client, "Anna"))
            await client.next("ghosts.list", lambda g: g["rides"])
        async with websockets.connect(await start(), max_size=None) as ws:
            assert (await Client(ws).next("ghosts.list"))["rides"] == []
