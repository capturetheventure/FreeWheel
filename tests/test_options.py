"""What auto-pause and trainer difficulty do to a simulated ride, and that each rider
has their own. The rules of auto-pause are in `test_autopause`."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

import pytest
import websockets

from bridge import autopause, server
from bridge.session import RideSession
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from routes import DEMO_ROUTE_PATH, Route, load_route
from sensors import sim
from sensors.control import TrainerControl
from sensors.sim import SimulatedRider
from tests.test_server import (
    _free_port,
    _msg,
    _next_of_type,
    _wait_until_listening,
    _workouts_desk,
)


@asynccontextmanager
async def bridge(tmp_path, *, rider: SimulatedRider | None = None, route=None):
    port = _free_port()
    task = asyncio.create_task(
        server._run_bridge(
            [],
            "127.0.0.1",
            port,
            simulated_rider=rider,
            route=route,
            rides_dir=tmp_path / "rides",
            profiles_file=tmp_path / "profiles.json",
        )
    )
    url = f"ws://127.0.0.1:{port}"
    await _wait_until_listening(url)
    try:
        yield url
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _add(ws, name: str, **settings) -> str:
    await ws.send(_msg("profiles.add", {"name": name, **settings}))
    return (await _next_of_type(ws, "profiles.added"))["data"]["profile_id"]


def _start(profile_id: str | None = None) -> str:
    whose = {} if profile_id is None else {"profile_id": profile_id}
    return _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5, **whose})


async def _finish(ws) -> None:
    await ws.send(_msg("session.stop", {"save": False}))
    await _next_of_type(ws, "session.summary")


class _Lazy(SimulatedRider):
    """Pedals when told to."""

    legs = True

    def advance(self, dt_s):
        readings = super().advance(dt_s)
        if not self.legs:
            for reading in readings:
                if "instantaneous_power_w" in reading:
                    reading["instantaneous_power_w"] = reading["instantaneous_cadence_rpm"] = 0
        return readings


async def test_the_ride_the_workout_and_the_trainer_wait_for_the_legs(monkeypatch, tmp_path):
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    monkeypatch.setattr(sim, "PERIOD_S", 0.05)
    for name in ("STOP_S", "GO_S", "GRACE_S"):
        monkeypatch.setattr(autopause, name, 0.2)
    rider = _Lazy(seed=1, warmup_s=0)
    async with bridge(tmp_path, rider=rider) as url, websockets.connect(url) as ws:
        await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
        await ws.send(_msg("workouts.select", {"workout_id": "short-and-sharp"}))
        await ws.send(
            _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5, "ftp_w": 200})
        )
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] > 60)
        await _held(ws, rider)

        rider.legs = False
        paused = await _next_of_type(ws, "telemetry.state", where=lambda d: d["auto_paused"])
        later = await _a_moment(ws)
        assert (rider.trainer.erg_watts, rider.trainer.gradient_pct) == (None, 0.0)
        assert later["data"]["session_elapsed_s"] == paused["data"]["session_elapsed_s"]

        rider.legs = True
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["session_state"] == "riding")
        await _held(ws, rider)


async def test_the_hills_are_as_steep_as_whoever_is_riding_wants_them(monkeypatch, tmp_path):
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    route = load_route(DEMO_ROUTE_PATH)
    rider = SimulatedRider(seed=1, warmup_s=0)
    rider._shift = lambda *_: None  # stays in the neutral gear, where road and trainer agree
    monkeypatch.setattr(Route, "at", lambda self, _d, at=Route.at: at(self, 2000.0))
    road = route.at(0).gradient_pct
    assert road > 6
    async with bridge(tmp_path, rider=rider, route=route) as url, websockets.connect(url) as ws:
        await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
        anna = await _add(ws, "Anna", trainer_difficulty_pct=50)
        tom = await _add(ws, "Tom")
        await ws.send(_start(anna))
        await _felt(ws, rider, road / 2)
        assert (await _next_of_type(ws, "telemetry.state"))["data"]["gradient_pct"] == road

        # Also from another window, during the ride. Tom's are Tom's.
        async with websockets.connect(url) as other:
            for whose, pct in ((anna, 20), (tom, 80)):
                change = {"profile_id": whose, "trainer_difficulty_pct": pct}
                await other.send(_msg("profiles.change", change))
        await _felt(ws, rider, road / 5)
        await _a_moment(ws)
        await _felt(ws, rider, road / 5)
        await _finish(ws)

        await ws.send(_start(tom))
        await _felt(ws, rider, road * 0.8)
        await _finish(ws)
        await ws.send(_start())  # nobody we know
        await _felt(ws, rider, road)


async def test_only_those_who_want_it_are_paused(monkeypatch, tmp_path):
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    monkeypatch.setattr(sim, "PERIOD_S", 0.05)
    for name in ("STOP_S", "GO_S", "GRACE_S"):
        monkeypatch.setattr(autopause, name, 0.2)
    rider = _Lazy(seed=1, warmup_s=0)
    rider.legs = False
    async with bridge(tmp_path, rider=rider) as url, websockets.connect(url) as ws:
        await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
        anna = await _add(ws, "Anna", auto_pause=False)
        tom = await _add(ws, "Tom")
        await ws.send(_start(anna))
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["session_state"] == "riding")
        assert (await _a_moment(ws))["data"]["session_state"] == "riding"
        await _finish(ws)
        await ws.send(_start(tom))
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["auto_paused"])


@pytest.mark.parametrize("workout", [None, "short-and-sharp"])
async def test_downhill_only_a_workouts_target_wants_legs(monkeypatch, tmp_path, workout):
    """The trainer holds a power both times."""
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    monkeypatch.setattr(sim, "PERIOD_S", 0.05)
    for name in ("STOP_S", "GO_S", "GRACE_S"):
        monkeypatch.setattr(autopause, name, 0.2)
    rider = _Lazy(seed=1, warmup_s=0)
    async with bridge(tmp_path, rider=rider) as url, websockets.connect(url) as ws:
        await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
        await ws.send(_msg("workouts.select", {"workout_id": workout}))
        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": -5}))
        await ws.send(
            _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5, "ftp_w": 200})
        )
        if workout is None:
            await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 150}))
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["speed_mps"] > 2)
        await _held(ws, rider)

        rider.legs = False
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] == 0)
        if workout is None:
            assert (await _a_moment(ws))["data"]["session_state"] == "riding"
        else:
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["auto_paused"])


async def test_a_workout_has_a_target_only_while_it_says_what_to_pedal(tmp_path):
    state = FusedState()
    session = RideSession(state, tmp_path)
    trainer = TrainerDriver(state, TrainerControl(), ride=lambda: session.state)
    desk = _workouts_desk(state, session, trainer)
    assert not desk.has_target
    await desk._select("endurance-hour")
    assert not desk.has_target  # only chosen

    desk.ride_started(200)
    segments = desk._player.workout.segments
    free = next(i for i, segment in enumerate(segments) if segment.start is None)
    for i in range(free):
        assert desk.has_target
        desk._player.skip(i)
    assert desk.running and not desk.has_target
    desk._player.skip(free)
    assert desk.has_target
    desk._player.leave()
    assert not desk.has_target

    desk.ride_started(200)
    for i in range(len(segments)):
        desk._player.skip(i)
    assert not desk.has_target  # through with it, but the ride goes on


# Both keep reading: a client that doesn't can't say goodbye in time either.


async def _felt(ws, rider: SimulatedRider, gradient_pct: float) -> None:
    await _next_of_type(
        ws,
        "telemetry.state",
        where=lambda _: abs(rider.trainer.gradient_pct - gradient_pct) < 0.11,
    )


async def _held(ws, rider: SimulatedRider) -> None:
    """The workout's target has reached the trainer, which happens in its own time."""
    await _next_of_type(ws, "telemetry.state", where=lambda _: rider.trainer.erg_watts is not None)


async def _a_moment(ws) -> dict:
    """More than the trainer's loop takes for a round. Returns the last telemetry."""
    first = await _next_of_type(ws, "telemetry.state")
    enough = first["data"]["timestamp_ms"] + 600
    return await _next_of_type(ws, "telemetry.state", where=lambda d: d["timestamp_ms"] > enough)


class TestOpenToTheNetwork:
    @pytest.mark.parametrize("own", [["127.0.0.1"], ["::1", "127.0.0.1"]])
    def test_nothing_is_said_on_this_computer_alone(self, capsys, own):
        server._warn_if_open(own)
        assert capsys.readouterr().err == ""

    @pytest.mark.parametrize("address", ["0.0.0.0", "::", "192.168.1.20", "fe80::1%en0"])
    def test_a_warning_names_what_others_can_do(self, capsys, address):
        server._warn_if_open(["127.0.0.1", address])
        said = capsys.readouterr().err
        assert f"listens on {address}, not only on this computer" in said
        assert "can control the trainer and the ride" in said

    async def test_goes_by_where_the_bridge_listens(self, monkeypatch, tmp_path):
        seen = []
        monkeypatch.setattr(server, "_warn_if_open", seen.append)
        async with bridge(tmp_path):
            assert seen == [["127.0.0.1"]]
