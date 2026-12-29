"""Tests for `bridge.server` — inbound dispatch, and the bridge end to end
over a real WebSocket (no BLE devices configured)."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import signal
import socket
import subprocess
import sys
import threading
from itertools import pairwise
from pathlib import Path
from typing import Any

import click
import fitdecode
import pytest
import websockets
from click.testing import CliRunner

from bridge import server
from bridge import trainer as bridge_trainer
from bridge.devices import DeviceManager
from bridge.messages import parse_any
from bridge.pairings import Pairing, PairingStore
from bridge.profile_store import ProfileStore
from bridge.profiles_desk import ProfilesDesk
from bridge.records_desk import RecordsDesk
from bridge.rides import RideLibrary
from bridge.rides_desk import RidesDesk
from bridge.route_library import MAX_FILE_BYTES, RouteLibrary
from bridge.routes_desk import RoutesDesk
from bridge.session import RideSession
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from bridge.workout_library import WorkoutLibrary
from bridge.workouts_desk import WorkoutsDesk
from routes import DEMO_ROUTE_PATH, STANDARD_ROUTE_PATHS, load_route
from sensors import ble, control, sim, sim_rider
from sensors.control import Simulation, TrainerControl
from sensors.profiles import device_info
from sensors.sim import SimulatedRider
from tests.fake_bluetooth import FakeBluetooth
from tests.fake_trainer import SILENT, FakeTrainer, sim_bytes
from tests.test_route_library import gpx
from tests.test_trainer_control import until

WINDOWS = sys.platform == "win32"


class _FakeSocket:
    """Stands in for a ServerConnection; records what the bridge replies."""

    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def send(self, payload: str) -> None:
        self.sent.append(json.loads(payload))


def _msg(type_: str, data: dict) -> str:
    return json.dumps({"type": type_, "v": 1, "ts": 1, "data": data})


def _workouts_desk(state: FusedState, session: RideSession, trainer: TrainerDriver) -> WorkoutsDesk:
    return WorkoutsDesk(
        WorkoutLibrary(server.DEFAULT_WORKOUTS_DIR),
        state,
        session,
        trainer,
        publish=lambda _payload: None,
        clock_ms=lambda: 0,
    )


async def _dispatch(raw: str, state: FusedState | None = None) -> tuple[FusedState, list[dict]]:
    state = state or FusedState()
    session = RideSession(state, server.DEFAULT_RIDES_DIR)
    ws = _FakeSocket()
    # No trainer connected.
    trainer = TrainerDriver(state, TrainerControl(), ride=lambda: session.state)
    devices = DeviceManager(ble, state.ingest)  # knows no devices
    desk = RidesDesk(
        RideLibrary(server.DEFAULT_RIDES_DIR),
        publish=lambda _payload: None,
        clock_ms=lambda: 0,
    )
    routes_desk = RoutesDesk(
        RouteLibrary(server.DEFAULT_ROUTES_DIR),
        state,
        session,
        publish=lambda _payload: None,
        route_envelope=server._route_envelope,
        clock_ms=lambda: 0,
    )
    await server._handle_inbound(
        raw,
        state,
        ws,  # type: ignore[arg-type]
        trainer,
        session,
        set(),
        devices,
        desk,
        routes_desk,
        _workouts_desk(state, session, trainer),
        ProfilesDesk(
            ProfileStore(server.DEFAULT_PROFILES_FILE),
            session,
            ride_as=lambda _rider: None,
            publish=lambda _payload: None,
            clock_ms=lambda: 0,
        ),
        RecordsDesk(
            RideLibrary(server.DEFAULT_RIDES_DIR),
            state,
            session,
            roads=dict,
            publish=lambda _payload: None,
            clock_ms=lambda: 0,
        ),
    )
    await trainer._step()
    return state, ws.sent


class TestHandleInbound:
    async def test_sim_resistance_sets_gradient_without_reply(self):
        state, sent = await _dispatch(
            _msg("control.set_resistance", {"mode": "sim", "gradient_pct": 4.5})
        )
        assert state.gradient_pct == pytest.approx(4.5)
        assert sent == []

    async def test_erg_without_a_ride_is_not_ready(self):
        _, sent = await _dispatch(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 220}))
        assert [(m["type"], m["data"]["code"], m["data"]["ref_type"]) for m in sent] == [
            ("error", "not_ready", "control.set_resistance")
        ]
        assert "Start one first" in sent[0]["data"]["message"]

    @pytest.mark.parametrize("type_", ["control.connect_device", "control.disconnect_device"])
    async def test_unknown_device_is_not_ready(self, type_):
        _, sent = await _dispatch(_msg(type_, {"id": "AA", "role": "trainer"}))
        assert sent[0]["data"]["code"] == "not_ready"
        assert sent[0]["data"]["ref_type"] == type_
        assert "Unknown device" in sent[0]["data"]["message"]

    async def test_session_start_resets_distance(self):
        state = FusedState(distance_m=1234.5)
        _, sent = await _dispatch(
            _msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}), state
        )
        assert state.distance_m == 0.0
        assert state.ride_params.rider_mass_kg == 78.0
        assert state.ride_params.bike_mass_kg == 8.5
        assert sent == []

    async def test_unknown_type_gets_unknown_type_error(self):
        # The protocol reserves a dedicated code for this, naming the type.
        _, sent = await _dispatch(_msg("control.launch_rocket", {}))
        assert len(sent) == 1
        assert sent[0]["data"]["code"] == "unknown_type"
        assert sent[0]["data"]["ref_type"] == "control.launch_rocket"

    async def test_malformed_payload_gets_validation_error(self):
        _, sent = await _dispatch(_msg("session.stop", {"saev": True}))
        assert sent[0]["data"]["code"] == "validation"

    async def test_non_json_gets_validation_error(self):
        _, sent = await _dispatch("definitely not json")
        assert sent[0]["data"]["code"] == "validation"

    async def test_nan_gradient_is_rejected_and_state_untouched(self):
        raw = (
            '{"type": "control.set_resistance", "v": 1, "ts": 1,'
            ' "data": {"mode": "sim", "gradient_pct": NaN}}'
        )
        state, sent = await _dispatch(raw)
        assert state.gradient_pct == 0.0
        assert sent[0]["data"]["code"] == "validation"

    async def test_client_error_report_is_not_answered(self):
        # Replying to an error with an error would let two peers ping-pong.
        _, sent = await _dispatch(
            _msg("error", {"code": "internal", "message": "client-side boom"})
        )
        assert sent == []


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def _next_of_type(ws, type_: str, *, where=lambda data: True) -> dict:
    # Only reached when something is wrong, or the computer very busy.
    async with asyncio.timeout(20):
        while True:
            msg = json.loads(await ws.recv())
            if msg["type"] == type_ and where(msg["data"]):
                return msg


async def _wait_until_listening(url: str) -> None:
    async with asyncio.timeout(20):
        while True:
            try:
                async with websockets.connect(url):
                    return
            except OSError:
                await asyncio.sleep(0.01)


@pytest.fixture
async def url():
    """A bridge with no BLE devices, listening on a free local port."""
    port = _free_port()
    task = asyncio.create_task(server._run_bridge([], "127.0.0.1", port))
    url = f"ws://127.0.0.1:{port}"
    await _wait_until_listening(url)
    yield url
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


class TestBridgeEndToEnd:
    async def test_messages_are_not_compressed(self, url):
        # A client offers it by default. Doing it would hold up the trainer.
        async with websockets.connect(url) as ws:
            assert ws.protocol.extensions == []

    async def test_telemetry_round_trip(self, url):
        async with websockets.connect(url) as ws:
            first = await _next_of_type(ws, "telemetry.state")
            assert first["v"] == 1
            assert first["data"]["gradient_pct"] == 0.0
            assert first["data"]["hr_bpm"] is None

            await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 6.0}))
            updated = await _next_of_type(
                ws, "telemetry.state", where=lambda d: d["gradient_pct"] == 6.0
            )
            assert updated["ts"] >= first["ts"]

    async def test_unknown_type_is_reported_and_stream_continues(self, url):
        async with websockets.connect(url) as ws:
            await ws.send(_msg("control.launch_rocket", {}))
            err = await _next_of_type(ws, "error")
            assert err["data"]["code"] == "unknown_type"
            # The connection survives a rejected message.
            await _next_of_type(ws, "telemetry.state")

    async def test_erg_without_a_trainer_is_answered(self, url):
        async with websockets.connect(url) as ws:
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 200}))
            err = await _next_of_type(ws, "error")
            assert err["data"]["code"] == "not_ready"
            assert err["data"]["ref_type"] == "control.set_resistance"


class TestBroadcastRate:
    """On a clock of its own, so that a busy computer doesn't matter."""

    @pytest.mark.real_rate
    async def test_work_does_not_slow_it_down_and_a_gap_is_not_made_up_for(self, monkeypatch):
        now = 100.0
        ticks: list[float] = []

        class Clock:
            """In place of `asyncio` in the bridge, as far as the loop needs it."""

            def get_running_loop(self):
                return self

            def time(self) -> float:
                return now

            async def sleep(self, delay: float) -> None:
                nonlocal now
                now += delay
                if len(ticks) == 45:
                    raise asyncio.CancelledError

        class Ride:
            def advance(self) -> None:
                nonlocal now
                ticks.append(now)
                now += 5.0 if len(ticks) == 21 else 0.004  # the work, and once a long sleep

            def tick(self) -> None:
                pass

        monkeypatch.setattr(server, "asyncio", Clock())
        ride = Ride()
        with pytest.raises(asyncio.CancelledError):
            await server._broadcast_loop(ride, ride, set(), *[ride] * 4)  # type: ignore[arg-type]
        # A loop that sleeps a full period after its work would take 1.08 s.
        assert ticks[20] - ticks[0] == pytest.approx(1.0)
        assert ticks[21] - ticks[20] == pytest.approx(5.0)
        assert ticks[41] - ticks[21] == pytest.approx(1.0)


@pytest.fixture
async def simulated_url(monkeypatch, tmp_path):
    """A bridge fed by a simulated rider who is already warmed up, and whose
    legs and heart rate strap don't keep a test waiting."""
    monkeypatch.setattr(sim, "CONNECT_S", 0)
    monkeypatch.setattr(sim, "PERIOD_S", 0.05)
    monkeypatch.setattr(sim_rider, "_LEGS_TAU_S", 0.1)
    monkeypatch.setattr(sim_rider, "_FLYWHEEL_LIGHTNESS", 50)
    monkeypatch.setattr(sim_rider, "_TICKS_PER_HR_READING", 1)
    port = _free_port()
    rider = SimulatedRider(seed=1, warmup_s=0)
    task = asyncio.create_task(
        server._run_bridge(
            [],
            "127.0.0.1",
            port,
            simulated_rider=rider,
            routes=RouteLibrary(tmp_path / "routes"),
            rides_dir=tmp_path / "rides",
        )
    )
    url = f"ws://127.0.0.1:{port}"
    await _wait_until_listening(url)
    yield url
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


class TestSimulatedBridge:
    async def test_delivers_live_telemetry(self, simulated_url):
        async with websockets.connect(simulated_url) as ws:
            # Speed is simulated from power, so the rider starts from rest:
            # wait for the first frame in which they are under way.
            first = await _next_of_type(
                ws,
                "telemetry.state",
                where=lambda d: (
                    d["speed_mps"] > 0
                    and d["cadence_rpm"] > 50
                    and d["power_w"] > 100
                    and (d["hr_bpm"] or 0) > 100
                ),
            )
            # ... and it keeps moving rather than repeating one reading.
            await _next_of_type(
                ws,
                "telemetry.state",
                where=lambda d: d["power_w"] not in (0, first["data"]["power_w"]),
            )

    async def test_erg_reaches_the_rider(self, simulated_url):
        async with websockets.connect(simulated_url) as ws:
            trainer = await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
            assert (trainer["data"]["erg_min_watts"], trainer["data"]["erg_max_watts"]) == (0, 800)
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 420}))
            await _next_of_type(ws, "trainer.state", where=lambda d: d["erg_watts"] == 420)
            # More than this rider ever does by themselves.
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] > 370)

    async def test_gradient_reaches_the_rider_who_shifts_down(self, simulated_url):
        async with websockets.connect(simulated_url) as ws:
            await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 15}))
            await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] < 11)
            # More than on the flat: the seed's first phase is a steady 188 W.
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] > 230)

    async def test_gear_reaches_the_legs_and_stays(self, simulated_url):
        async with websockets.connect(simulated_url) as ws:
            await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 3}))
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["cadence_rpm"] > 60)
            await ws.send(_msg("control.shift", {"steps": -30}))
            await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 1)
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["cadence_rpm"] > 105)


class TestCommandLine:
    @pytest.fixture
    def started_with(self, monkeypatch, tmp_path):
        """Run `main` in an empty folder, capturing what it would start."""
        calls: list[dict] = []

        async def fake_run_bridge(devices, *_args, simulated_rider=None, store=None, **_kwargs):
            paired = store and [(p.address, p.roles) for p in store.load()]
            calls.append({"devices": devices, "rider": simulated_rider, "paired": paired})

        monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
        monkeypatch.setattr(server, "_configure_logging", lambda verbose: None)
        monkeypatch.chdir(tmp_path)
        return calls

    # --seed before --simulate too: the flags must work in any order.
    @pytest.mark.parametrize("args", [["--simulate", "--seed", "5"], ["--seed", "5", "--simulate"]])
    def test_simulate_needs_no_devices_file(self, started_with, args):
        result = CliRunner().invoke(server.main, args)
        assert result.exit_code == 0, result.output
        assert started_with[0]["devices"] == []
        assert started_with[0]["paired"] is None
        assert started_with[0]["rider"].seed == 5

    @pytest.mark.parametrize(
        "devices_toml",
        [None, "# nothing yet\n", "[[device]\n", '[[device]]\naddress = "aa"\nservice = "hr"\n'],
    )
    def test_starts_with_nothing_paired_whatever_lies_around(
        self, started_with, tmp_path, no_real_pairings, devices_toml
    ):
        if devices_toml is not None:
            (tmp_path / "devices.toml").write_text(devices_toml)
        result = CliRunner().invoke(server.main, [])
        assert result.exit_code == 0, result.output
        assert started_with == [{"devices": [], "rider": None, "paired": []}]
        assert not no_real_pairings.exists()

    def test_devices_paired_earlier_are_kept(self, started_with, no_real_pairings):
        """In the format every version so far has written."""
        no_real_pairings.parent.mkdir()
        no_real_pairings.write_text(
            '{"version": 1, "devices": [{"address": "AA", "name": "Strap", '
            '"roles": ["hr"], "services": ["hr"]}]}'
        )
        assert CliRunner().invoke(server.main, []).exit_code == 0
        assert started_with[0]["paired"] == [("AA", ["hr"])]

    def test_explicit_devices_file_leaves_the_paired_ones_alone(
        self, started_with, tmp_path, no_real_pairings
    ):
        (tmp_path / "my.toml").write_text('[[device]]\naddress = "AA"\nservice = "hr"\n')
        result = CliRunner().invoke(server.main, ["--devices", "my.toml"])
        assert result.exit_code == 0, result.output
        assert started_with == [
            {"devices": [{"address": "AA", "service": "hr"}], "rider": None, "paired": None}
        ]
        assert not no_real_pairings.exists()

    def test_unreadable_pairings_are_reported_and_kept(self, started_with, no_real_pairings):
        no_real_pairings.parent.mkdir()
        no_real_pairings.write_text("{oops")
        result = CliRunner().invoke(server.main, [])
        assert result.exit_code == 1
        assert str(no_real_pairings) in result.output
        assert no_real_pairings.read_text() == "{oops"

    @pytest.mark.parametrize("order", [1, -1])
    def test_simulate_and_devices_are_mutually_exclusive(self, started_with, tmp_path, order):
        (tmp_path / "my.toml").write_text('[[device]]\naddress = "AA"\nservice = "hr"\n')
        args = ["--simulate", "--devices=my.toml"][::order]
        result = CliRunner().invoke(server.main, args)
        assert result.exit_code == 2
        assert "can't be used together" in result.output
        assert started_with == []

    def test_seed_without_simulate_is_rejected(self, started_with, tmp_path):
        (tmp_path / "devices.toml").write_text('[[device]]\naddress = "AA"\nservice = "hr"\n')
        result = CliRunner().invoke(server.main, ["--seed", "5"])
        assert result.exit_code == 2
        assert "--simulate" in result.output
        assert started_with == []


class TestSimulatedRideEndToEnd:
    @pytest.fixture
    async def riding_url(self, monkeypatch):
        """A bridge whose one BLE device is a fake power meter at 250 W."""

        async def fake_stream(target, services, on_reading, **_kwargs):
            while True:
                on_reading({"service": "power", "address": target, "instantaneous_power_w": 250})
                await asyncio.sleep(0.1)

        monkeypatch.setattr(ble, "stream_device", fake_stream)
        port = _free_port()
        devices = [{"address": "AA", "service": "power"}]
        task = asyncio.create_task(server._run_bridge(devices, "127.0.0.1", port))
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        yield url
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def test_power_becomes_speed_and_distance(self, riding_url):
        # Nobody is connected yet; the ride must already be under way.
        await asyncio.sleep(0.3)
        async with websockets.connect(riding_url) as ws:
            first = (await _next_of_type(ws, "telemetry.state"))["data"]
            assert first["power_w"] == 250.0
            assert first["speed_mps"] > 0.5
            assert first["distance_m"] > 0.05

            later = (
                await _next_of_type(
                    ws,
                    "telemetry.state",
                    where=lambda d: d["timestamp_ms"] >= first["timestamp_ms"] + 300,
                )
            )["data"]
            assert later["speed_mps"] > first["speed_mps"]
            # Distance is the integral of speed over the bridge's own clock.
            elapsed = (later["timestamp_ms"] - first["timestamp_ms"]) / 1000
            mean_speed = (first["speed_mps"] + later["speed_mps"]) / 2
            covered = later["distance_m"] - first["distance_m"]
            assert covered == pytest.approx(mean_speed * elapsed, rel=0.1)

            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            reset = await _next_of_type(
                ws, "telemetry.state", where=lambda d: d["distance_m"] < later["distance_m"]
            )
            assert reset["data"]["speed_mps"] > 0


class TestRouteEndToEnd:
    @pytest.fixture
    async def bridge(self, monkeypatch):
        """A bridge riding the demo loop: (url, the bridge's own state)."""
        states: list[FusedState] = []

        def capture(**kwargs) -> FusedState:
            states.append(FusedState(**kwargs))
            return states[-1]

        monkeypatch.setattr(server, "FusedState", capture)
        port = _free_port()
        route = load_route(DEMO_ROUTE_PATH)
        task = asyncio.create_task(server._run_bridge([], "127.0.0.1", port, route=route))
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        yield url, states[0]
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def test_route_comes_first_for_every_client(self, bridge):
        url, state = bridge
        for _ in range(2):
            async with websockets.connect(url) as ws:
                raw = await ws.recv()
                assert parse_any(raw).type == "route.loaded"
                data = json.loads(raw)["data"]
                assert (data["id"], data["is_loop"]) == ("demo-loop", True)
                distances = [p["distance_m"] for p in data["points"]]
                assert distances[0] == 0
                assert distances[-1] == data["total_distance_m"] == state.route.total_distance_m
                assert all(a < b for a, b in pairwise(distances))
                await _next_of_type(ws, "telemetry.state")

    async def test_position_and_gradient_follow_distance(self, bridge):
        url, state = bridge
        lap = state.route.total_distance_m
        async with websockets.connect(url) as ws:
            first = await _next_of_type(ws, "telemetry.state")
            assert first["data"]["route_position_m"] == 0

            # The client's gradient must not win over the road's.
            await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 20.0}))
            for distance in (2000.0, lap + 3500.0):
                state.distance_m = distance
                # Nobody is pedalling, but the rider coasts wherever the road
                # tips downhill, so compare each frame with its own distance.
                here = await _next_of_type(
                    ws,
                    "telemetry.state",
                    where=lambda d, want=distance: abs(d["distance_m"] - want) < 50,
                )
                ridden = here["data"]["distance_m"]
                assert here["data"]["route_position_m"] == pytest.approx(ridden % lap)
                assert here["data"]["gradient_pct"] == pytest.approx(
                    state.route.at(ridden).gradient_pct
                )
            assert here["data"]["gradient_pct"] < -5  # on the descent

    async def test_free_ride_sends_no_route(self, url):
        async with websockets.connect(url) as ws:
            first = [json.loads(await ws.recv()) for _ in range(10)]
        assert [m["type"] for m in first] == [
            "routes.list",
            "workouts.list",
            "profiles.list",
            "records.list",
            "workout.state",
            "efforts.state",
            "sensor.discovered",
            "trainer.state",
            "remote.state",
            "telemetry.state",
        ]
        assert first[0]["data"]["selected"] is None
        assert first[9]["data"]["route_position_m"] is None


class TestChoosingRoutes:
    @pytest.fixture
    async def bridge(self, monkeypatch, tmp_path):
        """Yields a function that starts a bridge the way `main` does, ending the
        one before: (url, the bridge's own state)."""
        states: list[FusedState] = []

        def capture(**kwargs) -> FusedState:
            states.append(FusedState(**kwargs))
            return states[-1]

        monkeypatch.setattr(server, "FusedState", capture)
        tasks: list[asyncio.Task] = []

        async def stop() -> None:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            tasks.clear()

        async def start() -> tuple[str, FusedState]:
            await stop()
            port = _free_port()
            library = RouteLibrary(tmp_path / "routes")
            run = server._run_bridge(
                [],
                "127.0.0.1",
                port,
                route=library.load_chosen(),
                routes=library,
                rides_dir=tmp_path / "rides",
            )
            tasks.append(asyncio.create_task(run))
            url = f"ws://127.0.0.1:{port}"
            await _wait_until_listening(url)
            return url, states[-1]

        yield start
        await stop()

    async def test_switching_puts_every_client_at_the_new_start(self, bridge):
        url, state = await bridge()
        async with websockets.connect(url) as ws, websockets.connect(url) as other:
            listed = await _next_of_type(ws, "routes.list")
            assert listed["data"]["selected"] == "demo-loop"
            assert [r["id"] for r in listed["data"]["routes"]] == [
                path.stem for path in STANDARD_ROUTE_PATHS
            ]
            await _next_of_type(other, "routes.list")
            state.distance_m, state.speed_mps = 2500.0, 9.0
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["distance_m"] > 2400)

            await ws.send(_msg("routes.select", {"route_id": "larch-pass"}))
            for client in (ws, other):
                # In this order, with no telemetry from the new road before it.
                after: list[dict] = []
                async with asyncio.timeout(5):
                    while not after or after[-1]["type"] != "routes.list":
                        msg = json.loads(await client.recv())
                        if after or msg["type"] == "route.loaded":
                            after.append(msg)
                        elif msg["type"] == "telemetry.state":
                            assert msg["data"]["distance_m"] != 0 or client is other
                assert [m["type"] for m in after] == ["route.loaded", "routes.list"]
                assert after[0]["data"]["name"] == "Larch Pass"
                assert after[1]["data"]["selected"] == "larch-pass"
                now = await _next_of_type(client, "telemetry.state")
                assert now["data"]["route_position_m"] == pytest.approx(0, abs=1)
                assert now["data"]["speed_mps"] < 1
                assert now["data"]["gradient_pct"] == pytest.approx(0, abs=0.1)

    async def test_a_route_that_is_gone_leaves_the_list(self, bridge, tmp_path):
        folder = tmp_path / "routes"
        folder.mkdir()
        (folder / "by-hand.gpx").write_bytes(DEMO_ROUTE_PATH.read_bytes())
        url, _ = await bridge()
        async with websockets.connect(url) as ws:
            listed = await _next_of_type(ws, "routes.list")
            assert listed["data"]["routes"][-1]["id"] == "own:by-hand"
            (folder / "by-hand.gpx").unlink()
            for command in ("routes.select", "routes.remove"):
                await ws.send(_msg(command, {"route_id": "own:by-hand"}))
                err = (await _next_of_type(ws, "error"))["data"]
                assert (err["ref_type"], err["message"]) == (
                    command,
                    "This route isn't there any more.",
                )
                listed = await _next_of_type(ws, "routes.list")
                assert len(listed["data"]["routes"]) == len(STANDARD_ROUTE_PATHS)

    async def test_a_ride_that_starts_during_a_removal_keeps_its_route(
        self, bridge, tmp_path, monkeypatch
    ):
        folder = tmp_path / "routes"
        folder.mkdir()
        (folder / "mine.gpx").write_bytes(DEMO_ROUTE_PATH.read_bytes())
        url, state = await bridge()
        async with websockets.connect(url) as ws, websockets.connect(url) as other:
            await ws.send(_msg("routes.select", {"route_id": "own:mine"}))
            await _next_of_type(ws, "routes.list", where=lambda d: d["selected"] == "own:mine")
            reading, go_on = threading.Event(), threading.Event()
            load = RouteLibrary.load

            def slow_load(library, route_id):
                reading.set()
                go_on.wait(5)
                return load(library, route_id)

            monkeypatch.setattr(RouteLibrary, "load", slow_load)
            await ws.send(_msg("routes.remove", {"route_id": "own:mine"}))
            await asyncio.to_thread(reading.wait, 5)
            await other.send(_msg("session.start", {"rider_mass_kg": 75, "bike_mass_kg": 8}))
            await _next_of_type(
                other, "telemetry.state", where=lambda d: d["session_state"] == "riding"
            )
            go_on.set()
            assert "during a ride" in (await _next_of_type(ws, "error"))["data"]["message"]
        assert state.route.id == "own:mine"
        assert (folder / "mine.gpx").exists()

    async def test_a_free_ride_after_a_route_begins_on_the_flat(self, bridge):
        url, _ = await bridge()
        async with websockets.connect(url) as ws:
            # The last gradient a client sends while a route is loaded has no
            # effect, not even on the free ride after it.
            await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 9.0}))
            await ws.send(_msg("routes.select", {"route_id": None}))
            listed = await _next_of_type(ws, "routes.list", where=lambda d: d["selected"] is None)
            assert len(listed["data"]["routes"]) == len(STANDARD_ROUTE_PATHS)
            now = await _next_of_type(ws, "telemetry.state")
            assert now["data"]["route_position_m"] is None
            assert now["data"]["gradient_pct"] == 0

    async def test_not_during_a_ride(self, bridge):
        url, state = await bridge()
        async with websockets.connect(url) as ws:
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("routes.select", {"route_id": "larch-pass"}))
            error = await _next_of_type(ws, "error")
            assert (error["data"]["code"], error["data"]["ref_type"]) == (
                "not_ready",
                "routes.select",
            )
            assert "Finish the ride first" in error["data"]["message"]
            await ws.send(_msg("session.pause", {}))
            await ws.send(_msg("routes.select", {"route_id": None}))
            await _next_of_type(ws, "error")
            assert state.route.id == "demo-loop"

            await ws.send(_msg("session.stop", {"save": False}))
            await ws.send(_msg("routes.select", {"route_id": "polder-ring"}))
            await _next_of_type(ws, "route.loaded", where=lambda d: d["id"] == "polder-ring")

    async def test_choosing_the_same_route_moves_nobody(self, bridge):
        url, state = await bridge()
        async with websockets.connect(url) as ws:
            await _next_of_type(ws, "routes.list")
            state.distance_m = 700.0
            await ws.send(_msg("routes.select", {"route_id": "demo-loop"}))
            await _next_of_type(ws, "routes.list")
            assert state.distance_m >= 700

    async def test_add_choose_restart_remove(self, bridge, tmp_path):
        url, _ = await bridge()
        content = base64.b64encode(gpx(1500, "Home Hill")).decode()
        async with websockets.connect(url) as ws, websockets.connect(url) as other:
            await _next_of_type(other, "routes.list")
            await ws.send(_msg("routes.add", {"file_name": "../hill.gpx", "content": content}))
            added = await _next_of_type(ws, "routes.added")
            route_id = added["data"]["route_id"]
            assert added["data"]["already_there"] is False
            listed = await _next_of_type(other, "routes.list")
            assert listed["data"]["routes"][-1]["name"] == "Home Hill"
            assert listed["data"]["selected"] == "demo-loop"
            await ws.send(_msg("routes.select", {"route_id": route_id}))
            await _next_of_type(ws, "route.loaded", where=lambda d: d["id"] == route_id)

        url, state = await bridge()
        assert state.route.id == route_id
        async with websockets.connect(url) as ws:
            loaded = await _next_of_type(ws, "route.loaded")
            assert loaded["data"]["name"] == "Home Hill"

            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("routes.remove", {"route_id": route_id}))
            assert "during a ride" in (await _next_of_type(ws, "error"))["data"]["message"]
            await ws.send(_msg("session.stop", {"save": False}))
            await ws.send(_msg("routes.remove", {"route_id": route_id}))
            await _next_of_type(ws, "route.loaded", where=lambda d: d["id"] == "demo-loop")
            await _next_of_type(
                ws, "routes.list", where=lambda d: len(d["routes"]) == len(STANDARD_ROUTE_PATHS)
            )
        assert [p.name for p in (tmp_path / "routes").iterdir()] == ["chosen-route.json"]

    async def test_landscape(self, bridge):
        url, state = await bridge()
        async with websockets.connect(url) as ws, websockets.connect(url) as other:
            await _next_of_type(other, "routes.list")
            state.distance_m = 700.0
            change = {"route_id": "demo-loop", "biome": "outback"}
            await ws.send(_msg("routes.set_biome", change))
            loaded = await _next_of_type(
                other, "route.loaded", where=lambda d: d["biome"] == "outback"
            )
            assert loaded["data"]["id"] == "demo-loop"
            listed = await _next_of_type(other, "routes.list")
            assert listed["data"]["routes"][0]["chosen_biome"] == "outback"
            assert state.distance_m >= 700  # the same road

            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("routes.set_biome", {**change, "biome": None}))
            assert "during a ride" in (await _next_of_type(ws, "error"))["data"]["message"]
            assert state.route.biome == "outback"
            # Others aren't being ridden.
            await ws.send(_msg("routes.set_biome", {"route_id": "larch-pass", "biome": "outback"}))
            await _next_of_type(
                ws,
                "routes.list",
                where=lambda d: (
                    [r["id"] for r in d["routes"] if r["chosen_biome"]]
                    == ["demo-loop", "larch-pass"]
                ),
            )
            await ws.send(_msg("session.stop", {"save": False}))

        url, state = await bridge()
        assert state.route.biome == "outback"
        async with websockets.connect(url) as ws:
            await ws.send(_msg("routes.set_biome", {**change, "biome": None}))
            await _next_of_type(ws, "route.loaded", where=lambda d: d["biome"] == "countryside")
            await ws.send(_msg("routes.set_biome", {**change, "biome": "moon"}))
            assert (await _next_of_type(ws, "error"))["data"]["code"] == "validation"
            content = base64.b64encode(gpx()).decode()
            for biome in ("outback", None):  # the second time it is there already
                file = {"file_name": "a.gpx", "content": content, "biome": biome}
                await ws.send(_msg("routes.add", file))
                await _next_of_type(ws, "routes.added")
                await ws.send(_msg("routes.get_list", {}))
                listed = await _next_of_type(ws, "routes.list")
                assert listed["data"]["routes"][-1]["chosen_biome"] == "outback"

    async def test_bad_requests_change_nothing(self, bridge):
        url, state = await bridge()
        bad = [
            ("routes.select", {"route_id": "own:../../secret"}, "isn't there"),
            ("routes.remove", {"route_id": "larch-pass"}, "added yourself"),
            ("routes.add", {"file_name": "a.gpx", "content": "%%%"}, "base64"),
            ("routes.add", {"file_name": "a.gpx", "content": "AAAA"}, "isn't a GPX file"),
        ]
        async with websockets.connect(url) as ws:
            for type_, data, reason in bad:
                await ws.send(_msg(type_, data))
                error = await _next_of_type(ws, "error")
                assert error["data"]["ref_type"] == type_
                assert reason in error["data"]["message"]
            await ws.send(_msg("routes.select", {}))
            assert (await _next_of_type(ws, "error"))["data"]["code"] == "validation"
        assert state.route.id == "demo-loop"

    async def test_large_file_fits_into_a_message(self, bridge):
        url, _ = await bridge()
        data = gpx(5000)
        data += b" " * (MAX_FILE_BYTES - len(data))
        async with websockets.connect(url) as ws:
            content = base64.b64encode(data).decode()
            await ws.send(_msg("routes.add", {"file_name": "a" * 255, "content": content}))
            await _next_of_type(ws, "routes.added")


class TestRouteOptions:
    @pytest.fixture
    def run(self, monkeypatch, tmp_path):
        """Invoke the CLI without starting a bridge; returns (result, route)."""
        devices = tmp_path / "devices.toml"
        devices.write_text('[[device]]\naddress = "AA"\nservice = "hr"\n')
        started: list = []

        async def fake_run_bridge(*_args, route=None, **_kwargs) -> None:
            started.append(route)

        monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
        # It rewires the root logger, which would outlive the test.
        monkeypatch.setattr(server, "_configure_logging", lambda _verbose: None)

        def invoke(*args: str):
            result = CliRunner().invoke(server.main, ["--devices", str(devices), *args])
            return result, started[-1] if started else None

        return invoke

    def test_default_is_the_demo_route(self, run):
        result, route = run()
        assert result.exit_code == 0, result.output
        assert route.id == "demo-loop"

    def test_no_route(self, run):
        result, route = run("--no-route")
        assert result.exit_code == 0, result.output
        assert route is None

    def test_command_line_wins_over_the_last_choice_and_keeps_it(self, run, routes_dir, tmp_path):
        RouteLibrary(routes_dir).remember("polder-ring")
        assert run()[1].id == "polder-ring"
        path = tmp_path / "race.gpx"
        path.write_bytes(gpx())
        assert run("--route", str(path))[1].id == "given:race"
        assert run("--no-route")[1] is None
        assert run()[1].id == "polder-ring"

    def test_routes_dir(self, run, tmp_path):
        RouteLibrary(tmp_path / "mine").remember("larch-pass")
        assert run("--routes-dir", str(tmp_path / "mine"))[1].id == "larch-pass"

    def test_workouts_dir(self, run, monkeypatch, tmp_path):
        given: list = []

        async def fake_run_bridge(*_args, workouts_dir, **_kwargs) -> None:
            given.append(workouts_dir)

        monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
        run("--workouts-dir", str(tmp_path / "plans"))
        run()
        assert given == [tmp_path / "plans", None]  # the default, see `_run_bridge`

    def test_route_and_no_route_exclude_each_other(self, run):
        result, _ = run("--no-route", "--route", str(DEMO_ROUTE_PATH))
        assert result.exit_code == 2

    def test_unusable_file_is_reported(self, run, tmp_path):
        bad = tmp_path / "bad.gpx"
        bad.write_text("<gpx/>")
        result, _ = run("--route", str(bad))
        assert result.exit_code == 1
        assert "bad.gpx" in result.output
        assert "no track" in result.output


class TestOriginCheck:
    """Browsers let any website open a WebSocket to localhost, so the bridge
    must turn away pages that weren't served from this machine."""

    async def _connects(self, url: str, origin: str | None) -> bool:
        try:
            async with websockets.connect(url, origin=origin) as ws:
                await _next_of_type(ws, "telemetry.state")
            return True
        except websockets.InvalidStatus as e:
            assert e.response.status_code == 403
            return False

    @pytest.mark.parametrize(
        "origin",
        [
            None,  # native client: bridge.probe, websocat
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://localhost",
            "https://localhost:8443",
            "http://[::1]:3000",
        ],
    )
    async def test_local_origins_accepted(self, url, origin):
        assert await self._connects(url, origin)

    @pytest.mark.parametrize(
        "origin",
        [
            "https://evil.example",
            "http://localhost.evil.example",
            "http://localhost:5173.evil.example",
            "http://evil.example/?http://localhost:5173",
            "http://192.168.1.20:5173",
            "https://127.0.0.1.evil.example",
            "http://evil.example#http://localhost:5173",
            "http://evil.example:8765",  # its name now points here, see DNS rebinding
            "http://localhost:5173, http://evil.example",
            "chrome-extension://localhost",
            "http://localhost:5173/",  # no browser sends this
            "null",  # file:// pages and sandboxed iframes
        ],
    )
    async def test_foreign_origins_refused(self, url, origin):
        assert not await self._connects(url, origin)

    async def test_extra_origin_can_be_allowed(self):
        port = _free_port()
        lan = "http://192.168.1.20:5173"
        task = asyncio.create_task(server._run_bridge([], "127.0.0.1", port, (lan,)))
        url = f"ws://127.0.0.1:{port}"
        try:
            await _wait_until_listening(url)
            assert await self._connects(url, lan)
            for other in (
                "http://192.168.1.21:5173",
                "https://192.168.1.20:5173",
                "http://192.168.1.20",
                "http://192.168.1.20:51730",
                "http://192.168.1.20:5173.evil.example",
                "http://192x168.1.20:5173",  # a dot is a dot
            ):
                assert not await self._connects(url, other)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    @pytest.mark.parametrize(
        "origins",
        [
            ["https://evil.example", "http://localhost:5173"],
            ["http://localhost:5173", "https://evil.example"],
        ],
    )
    async def test_a_second_origin_header_is_no_way_in(self, url, origins):
        reader, writer = await asyncio.open_connection("127.0.0.1", int(url.rpartition(":")[2]))
        lines = ["GET / HTTP/1.1", "Host: 127.0.0.1", "Upgrade: websocket", "Connection: Upgrade"]
        lines += ["Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="]
        lines += [f"Origin: {origin}" for origin in origins]
        writer.write("\r\n".join([*lines, "", ""]).encode())
        answer = await reader.readline()
        writer.close()
        assert b" 101 " not in answer
        assert b" 40" in answer

    @pytest.mark.parametrize(
        ("given", "origin"),
        [
            ("https://someone.github.io", "https://someone.github.io"),
            (" https://Someone.GitHub.io/FreeWheel/?mock=1 ", "https://someone.github.io"),
            ("https://ride.example:443/", "https://ride.example"),
            ("http://[fd00::1]:8080/x", "http://[fd00::1]:8080"),
            ("https://räder.example", "https://xn--rder-loa.example"),
        ],
    )
    def test_an_address_becomes_the_origin_browsers_send(self, given, origin):
        assert server._origin(given) == origin

    @pytest.mark.parametrize(
        "given",
        [
            "*",
            "null",
            "",
            "https://",
            "https://*.github.io",
            "someone.github.io",
            "file:///x",
            "https://a@b.example",
            "http://a.example:x",
        ],
    )
    def test_what_is_no_address_is_an_error(self, given):
        with pytest.raises(click.BadParameter):
            server._origin(given)


class TestSessionEndToEnd:
    """A session over the socket, down to the file on disk."""

    START = _msg("session.start", {"rider_mass_kg": 78, "bike_mass_kg": 8.5, "label": "Z2 ride"})

    @pytest.fixture
    async def bridge(self, monkeypatch, tmp_path):
        """A bridge ridden at a constant 250 W: (url, rides folder, its task)."""

        async def fake_stream(target, services, on_reading, **_kwargs):
            while True:
                on_reading({"service": "power", "address": target, "instantaneous_power_w": 250})
                await asyncio.sleep(0.05)

        monkeypatch.setattr(ble, "stream_device", fake_stream)
        port = _free_port()
        rides = tmp_path / "my rides"
        task = asyncio.create_task(
            server._run_bridge(
                [{"address": "AA", "service": "power"}],
                "127.0.0.1",
                port,
                route=load_route(DEMO_ROUTE_PATH),
                rides_dir=rides,
            )
        )
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        yield url, rides, task
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def _in_state(self, ws, state: str, where=lambda d: True) -> dict:
        msg = await _next_of_type(
            ws, "telemetry.state", where=lambda d: d["session_state"] == state and where(d)
        )
        return msg["data"]

    async def test_start_pause_resume_stop(self, bridge):
        url, rides, _ = bridge
        async with websockets.connect(url) as ws, websockets.connect(url) as other:
            # Live before any start, but not recorded.
            before = await self._in_state(ws, "not_started", lambda d: d["speed_mps"] > 0.5)
            assert before["session_elapsed_s"] is None
            assert not rides.exists()

            await ws.send(self.START)
            started = await self._in_state(ws, "riding")
            assert started["session_elapsed_s"] < 0.5
            assert started["distance_m"] < 1
            await self._in_state(ws, "riding", lambda d: d["session_elapsed_s"] > 0.3)

            await other.send(_msg("session.pause", {}))  # any client may
            paused = await self._in_state(ws, "paused")
            assert paused["speed_mps"] == 0
            assert paused["power_w"] == 250
            for _ in range(4):
                still = await self._in_state(ws, "paused")
                assert still["distance_m"] == paused["distance_m"]
                assert still["session_elapsed_s"] == paused["session_elapsed_s"]

            await ws.send(_msg("session.resume", {}))
            resumed = await self._in_state(ws, "riding")
            assert 0 <= resumed["distance_m"] - paused["distance_m"] < 1
            await self._in_state(ws, "riding", lambda d: d["session_elapsed_s"] > 0.6)

            await ws.send(_msg("session.stop", {"save": True}))
            summary = (await _next_of_type(ws, "session.summary"))["data"]
            # The other client learns about it too.
            assert (await _next_of_type(other, "session.summary"))["data"] == summary
            after = await self._in_state(ws, "not_started")
            assert after["session_elapsed_s"] is None

        assert summary["label"] == "Z2 ride"
        assert 0.6 < summary["duration_s"] < 1.5
        assert summary["distance_m"] > resumed["distance_m"]
        assert summary["max_power_w"] == 250
        assert summary["avg_power_w"] == pytest.approx(250)
        assert summary["avg_hr_bpm"] is None
        assert summary["energy_kj"] == pytest.approx(0.25 * summary["duration_s"])
        assert summary["save_error"] is None
        path = Path(summary["file_path"])
        # The ride, and its label for `bridge.rides`.
        assert sorted(rides.iterdir()) == [path, path.with_suffix(".json")]
        assert path.name.endswith("_z2-ride.fit")
        with fitdecode.FitReader(path) as fit:
            names = [f.name for f in fit if isinstance(f, fitdecode.FitDataMessage)]
        assert "record" in names
        assert names[-1] == "activity"

    async def test_discard_leaves_no_file(self, bridge):
        url, rides, _ = bridge
        async with websockets.connect(url) as ws:
            await ws.send(self.START)
            await self._in_state(ws, "riding")
            await ws.send(_msg("session.stop", {"save": False}))
            summary = await _next_of_type(ws, "session.summary")
        assert summary["data"]["file_path"] is None
        assert summary["data"]["save_error"] is None
        assert list(rides.iterdir()) == []

    async def test_commands_that_need_a_ride_or_none(self, bridge):
        url, _, _ = bridge
        async with websockets.connect(url) as ws:
            for type_ in ("session.pause", "session.resume", "session.stop"):
                await ws.send(_msg(type_, {}))
                err = (await _next_of_type(ws, "error"))["data"]
                assert (err["code"], err["ref_type"]) == ("not_ready", type_)

            await ws.send(self.START)
            ridden = await self._in_state(ws, "riding", lambda d: d["session_elapsed_s"] > 0.2)
            await ws.send(self.START)
            err = (await _next_of_type(ws, "error"))["data"]
            assert (err["code"], err["ref_type"]) == ("not_ready", "session.start")
            later = await self._in_state(ws, "riding")
            assert later["session_elapsed_s"] >= ridden["session_elapsed_s"]

    async def test_ride_goes_on_without_the_client_that_started_it(self, bridge):
        url, _, _ = bridge
        async with websockets.connect(url) as ws:
            await ws.send(self.START)
            left = await self._in_state(ws, "riding")
        await asyncio.sleep(0.2)
        async with websockets.connect(url) as ws:
            back = await self._in_state(ws, "riding")
        assert back["session_elapsed_s"] > left["session_elapsed_s"] + 0.15
        assert back["distance_m"] > left["distance_m"]

    async def test_shutdown_saves_the_ride(self, bridge):
        url, rides, task = bridge
        async with websockets.connect(url) as ws:
            await ws.send(self.START)
            await self._in_state(ws, "riding")
            task.cancel()
            summary = await _next_of_type(ws, "session.summary")
        await asyncio.gather(task, return_exceptions=True)
        assert [Path(summary["data"]["file_path"])] == list(rides.glob("*.fit"))

    async def test_ride_that_cannot_be_recorded_does_not_start(self, bridge):
        url, rides, _ = bridge
        rides.write_text("a file where the folder should go")
        async with websockets.connect(url) as ws:
            await ws.send(self.START)
            err = (await _next_of_type(ws, "error"))["data"]
            assert (err["code"], err["ref_type"]) == ("internal", "session.start")
            await self._in_state(ws, "not_started")


class TestBridgeProcess:
    """The real program, ended the way it is in real life."""

    async def _ride_then(self, sig: signal.Signals | None, rides: Path) -> None:
        """Without a signal it is killed, which nothing can prepare for."""
        # When the tests run as a shell's background job, Ctrl+C is ignored, and
        # child processes would inherit that. On Windows, a console event goes to
        # a whole group, and that shouldn't be the one of the tests.
        apart: dict[str, Any] = (
            {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
            if WINDOWS
            else {"preexec_fn": lambda: signal.signal(signal.SIGINT, signal.default_int_handler)}
        )
        port = _free_port()
        process = await asyncio.create_subprocess_exec(
            *(sys.executable, "-m", "bridge.server", "--simulate"),
            *("--port", str(port), "--rides-dir", str(rides)),
            *("--routes-dir", str(rides.with_name("routes"))),
            stderr=asyncio.subprocess.DEVNULL,
            **apart,
        )
        try:
            url = f"ws://127.0.0.1:{port}"
            await _wait_until_listening(url)
            async with websockets.connect(url) as ws:
                await ws.send(TestSessionEndToEnd.START)
                await _next_of_type(
                    ws, "telemetry.state", where=lambda d: (d["session_elapsed_s"] or 0) > 0.1
                )
            if sig is None:
                process.kill()
            else:
                os.kill(process.pid, sig)
            async with asyncio.timeout(5):
                await process.wait()
        finally:
            if process.returncode is None:
                process.kill()

    async def test_ending_it_saves_and_kill_is_recovered_at_the_next_start(self, tmp_path):
        # Closing the terminal window is SIGHUP; `kill` and logging out, SIGTERM.
        # On Windows a program can only be sent Ctrl+Break, which takes the same
        # way as closing the window (`bridge.stopping`).
        ends = ["CTRL_BREAK_EVENT"] if WINDOWS else ["SIGINT", "SIGTERM", "SIGHUP"]
        await asyncio.gather(
            *(self._ride_then(getattr(signal, name), tmp_path / name) for name in ends),
            self._ride_then(None, tmp_path / "kill"),
        )
        for ended in ends:
            assert sorted(p.suffix for p in (tmp_path / ended).iterdir()) == [".fit", ".json"]
        assert sorted(p.suffix for p in (tmp_path / "kill").iterdir()) == [".journal", ".json"]

        task = asyncio.create_task(
            server._run_bridge([], "127.0.0.1", _free_port(), rides_dir=tmp_path / "kill")
        )
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert sorted(p.suffix for p in (tmp_path / "kill").iterdir()) == [".fit", ".json"]


class TestTrainerControlEndToEnd:
    """Client message in, control-point bytes out."""

    START = _msg("session.start", {"rider_mass_kg": 75, "bike_mass_kg": 8})

    @pytest.fixture
    async def ride(self, monkeypatch, tmp_path):
        trainer = FakeTrainer()
        trainer.readable[device_info.CHARACTERISTICS["model"]] = b"D500V2"
        trainer.readable[device_info.CHARACTERISTICS["firmware"]] = b"1.06"
        monkeypatch.setattr(ble, "BleakClient", trainer.client)
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.01)
        port = _free_port()
        devices = [{"address": "AA", "service": "trainer"}]
        task = asyncio.create_task(
            server._run_bridge(devices, "127.0.0.1", port, rides_dir=tmp_path)
        )
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        async with websockets.connect(url) as ws:
            yield trainer, ws
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def test_gradient_then_erg_then_gradient(self, ride):
        trainer, ws = ride
        await trainer.wait_for(sim_bytes(0.0))  # flat until told otherwise
        await ws.send(self.START)

        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 4.5}))
        await trainer.wait_for(sim_bytes(4.5))

        await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 220}))
        await trainer.wait_for(b"\x05\xdc\x00")

        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 4.5}))
        await trainer.wait_for(sim_bytes(4.5))

    async def test_refusal_reaches_the_client_and_telemetry_continues(self, ride):
        trainer, ws = ride
        trainer.answers[0x05] = 0x02
        await trainer.wait_for(sim_bytes(0.0))
        await ws.send(self.START)
        await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 220}))
        err = await _next_of_type(ws, "error")
        assert err["data"]["code"] == "not_ready"
        assert "op code not supported" in err["data"]["message"]

        trainer.notify_power_w(250)
        await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] == 250.0)

    async def test_trainer_state_tells_what_is_in_force(self, ride):
        trainer, ws = ride
        state = await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
        parse_any(state)
        assert state["data"] == {
            "controllable": True,
            "mode": "sim",
            "erg_watts": None,
            "erg_applied_watts": None,
            "erg_min_watts": 0,
            "erg_max_watts": 800,
            "gear": 12,
            "gear_count": 24,
            "gear_ratio": 2.4,
            "model": "D500V2",
            "firmware": "1.06",
            "control": "granted",
            "road": "gradient",
            "holds_power": True,
            "problem": None,
        }
        # Beyond what the trainer can do: accepted, and visibly limited.
        await ws.send(self.START)
        await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 900}))
        erg = await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "erg")
        assert (erg["data"]["erg_watts"], erg["data"]["erg_applied_watts"]) == (900, 800)

        trainer.drop_connection()
        await _next_of_type(ws, "trainer.state", where=lambda d: not d["controllable"])

    async def test_shift_reaches_the_trainer_and_every_client(self, ride):
        trainer, ws = ride
        await trainer.wait_for(sim_bytes(0.0))
        await ws.send(self.START)
        await ws.send(_msg("control.shift", {"steps": 1}))
        state = await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 13)
        assert state["data"]["gear_ratio"] == 2.61
        await trainer.wait_for(sim_bytes(0.47))
        # The road, and with it the bike's speed, is the same as before.
        telemetry = await _next_of_type(ws, "telemetry.state")
        assert telemetry["data"]["gradient_pct"] == 0

    async def test_every_ride_starts_in_the_neutral_gear(self, ride):
        _, ws = ride
        await ws.send(self.START)
        await ws.send(_msg("control.shift", {"steps": 5}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 17)
        await ws.send(_msg("session.stop", {"save": False}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 12)
        await ws.send(_msg("control.shift", {"steps": 5}))  # nothing to shift
        await ws.send(self.START)
        await ws.send(_msg("control.shift", {"steps": 1}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 13)


class TestTrainerIsFlatOutsideARide:
    """On a road that climbs at 5 % from the first metre to the last, or in a
    free ride. Nobody pedals, so the rider stays where they are."""

    START = _msg("session.start", {"rider_mass_kg": 75, "bike_mass_kg": 8})
    ERG = _msg("control.set_resistance", {"mode": "erg", "erg_watts": 100})
    ERG_BYTES = b"\x05\x64\x00"

    @pytest.fixture
    async def start(self, monkeypatch, tmp_path):
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.01)
        async with asyncio.TaskGroup() as running, contextlib.AsyncExitStack() as sockets:
            tasks: list[asyncio.Task] = []

            async def start(*, climb: bool = True):
                trainer = FakeTrainer()
                monkeypatch.setattr(ble, "BleakClient", trainer.client)
                route = None
                if climb:
                    path = tmp_path / "climb.gpx"
                    path.write_bytes(gpx())
                    route = load_route(path)
                port = _free_port()
                bridge = server._run_bridge(
                    [{"address": "AA", "service": "trainer"}],
                    "127.0.0.1",
                    port,
                    route=route,
                    routes=RouteLibrary(tmp_path / "routes"),
                    rides_dir=tmp_path / "rides",
                )
                tasks.append(running.create_task(bridge))
                url = f"ws://127.0.0.1:{port}"
                await _wait_until_listening(url)
                # These tests watch the trainer and leave telemetry unread. With a
                # full queue, closing would take ten seconds.
                ws = await sockets.enter_async_context(websockets.connect(url, max_queue=None))
                await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
                return trainer, ws

            yield start
            for task in tasks:
                task.cancel()

    @staticmethod
    async def _climbing(trainer: FakeTrainer) -> bytes:
        """Wait for the first target that isn't flat."""
        await until(lambda: trainer.targets[-1] != sim_bytes(0.0))
        return trainer.targets[-1]

    @staticmethod
    async def _stays_flat(trainer: FakeTrainer) -> None:
        await trainer.wait_for(sim_bytes(0.0))
        await asyncio.sleep(0.1)
        assert trainer.targets[-1] == sim_bytes(0.0)

    async def test_before_the_first_start(self, start):
        trainer, ws = await start()
        await ws.send(_msg("control.shift", {"steps": 5}))
        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 9}))
        await ws.send(self.ERG)
        err = await _next_of_type(ws, "error")
        assert (err["data"]["code"], err["data"]["ref_type"]) == (
            "not_ready",
            "control.set_resistance",
        )
        await asyncio.sleep(0.1)
        assert set(trainer.targets) == {sim_bytes(0.0)}

        await ws.send(self.START)
        assert await self._climbing(trainer) == sim_bytes(5.0)

    @pytest.mark.parametrize("save", [True, False])
    async def test_after_erg(self, start, save):
        trainer, ws = await start()
        await ws.send(self.START)
        await ws.send(self.ERG)
        await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "erg")
        await trainer.wait_for(self.ERG_BYTES)
        await ws.send(_msg("session.stop", {"save": save}))
        # As the web client did after its first ride on a real trainer.
        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 2.57}))
        await self._stays_flat(trainer)
        await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "sim")

    @pytest.mark.parametrize("save", [True, False])
    async def test_after_a_climb_in_a_hard_gear(self, start, save):
        trainer, ws = await start()
        await ws.send(self.START)
        assert await self._climbing(trainer) == sim_bytes(5.0)
        await ws.send(_msg("control.shift", {"steps": 6}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 18)
        await ws.send(_msg("session.stop", {"save": save}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["gear"] == 12)
        await self._stays_flat(trainer)

        # The next ride has the road at once, in the neutral gear.
        await ws.send(self.START)
        assert await self._climbing(trainer) == sim_bytes(5.0)

    async def test_after_an_erg_request_that_is_never_answered(self, start, monkeypatch):
        monkeypatch.setattr(control, "RESPONSE_TIMEOUT_S", 0.1)
        trainer, ws = await start()
        await ws.send(self.START)
        await self._climbing(trainer)
        trainer.answers[0x05] = SILENT
        await ws.send(self.ERG)
        await trainer.wait_for(self.ERG_BYTES)
        await ws.send(_msg("session.stop", {"save": True}))
        await _next_of_type(ws, "session.summary")
        # The trainer may have applied it regardless.
        await self._stays_flat(trainer)

    async def test_while_paused(self, start):
        trainer, ws = await start()
        await ws.send(self.START)
        await trainer.wait_for(sim_bytes(5.0))
        await ws.send(_msg("session.pause", {}))
        await self._stays_flat(trainer)
        await ws.send(_msg("session.resume", {}))
        await trainer.wait_for(sim_bytes(5.0))

    async def test_a_pause_keeps_erg_and_takes_a_new_target(self, start):
        trainer, ws = await start()
        await ws.send(self.START)
        await ws.send(self.ERG)
        await trainer.wait_for(self.ERG_BYTES)
        await ws.send(_msg("session.pause", {}))
        await self._stays_flat(trainer)
        await ws.send(_msg("control.shift", {"steps": 1}))
        await _next_of_type(ws, "trainer.state", where=lambda d: d["erg_watts"] == 105)
        assert trainer.targets[-1] == sim_bytes(0.0)
        await ws.send(_msg("session.resume", {}))
        await trainer.wait_for(b"\x05\x69\x00")

    async def test_erg_asked_for_in_a_pause_and_then_refused(self, start):
        trainer, ws = await start()
        trainer.answers[0x05] = 0x02
        await ws.send(self.START)
        await trainer.wait_for(sim_bytes(5.0))
        await ws.send(_msg("session.pause", {}))
        await self._stays_flat(trainer)
        await ws.send(self.ERG)
        await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "erg")
        await ws.send(_msg("session.resume", {}))
        await trainer.wait_for(self.ERG_BYTES)
        await trainer.wait_for(sim_bytes(5.0))  # not stuck on the flat
        await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "sim")

    async def test_free_ride(self, start):
        trainer, ws = await start(climb=False)
        gradient = _msg("control.set_resistance", {"mode": "sim", "gradient_pct": 6.0})
        await ws.send(gradient)
        await asyncio.sleep(0.05)
        assert set(trainer.targets) == {sim_bytes(0.0)}
        await ws.send(self.START)
        await ws.send(gradient)
        await trainer.wait_for(sim_bytes(6.0))
        await ws.send(_msg("session.pause", {}))
        await self._stays_flat(trainer)
        await ws.send(_msg("session.resume", {}))
        await trainer.wait_for(sim_bytes(6.0))
        await ws.send(_msg("session.stop", {"save": True}))
        await self._stays_flat(trainer)

    async def test_finished_while_the_trainer_is_away(self, start, monkeypatch):
        monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 0.1)
        trainer, ws = await start()
        await ws.send(self.START)
        await ws.send(self.ERG)
        await trainer.wait_for(self.ERG_BYTES)
        await _next_of_type(ws, "trainer.state", where=lambda d: d["mode"] == "erg")
        trainer.requests.clear()
        trainer._seen = 0
        trainer.drop_connection()
        await ws.send(_msg("session.stop", {"save": True}))
        await _next_of_type(ws, "session.summary")
        await self._stays_flat(trainer)
        assert set(trainer.targets) == {sim_bytes(0.0)}

    @pytest.mark.parametrize("button", ["pause", "resume"])
    async def test_the_remotes_buttons_do_the_same(self, tmp_path, button):
        state = FusedState()
        session = RideSession(state, tmp_path)
        trainer = TrainerDriver(state, TrainerControl(), ride=lambda: session.state)

        workouts = _workouts_desk(state, session, trainer)

        def press(button: str) -> None:
            server._press_button(button, trainer, session, set(), workouts)  # type: ignore[arg-type]

        press("harder")
        press("mode")
        assert (trainer.gear, trainer.snapshot().mode) == (12, "sim")
        assert trainer._request is None  # nothing to complain about either
        session.start(75, 8)
        state.set_gradient(5)
        press("harder")
        await trainer._step()
        assert trainer._control.target.gradient_pct > 5
        press("pause")
        assert trainer._wake.is_set()
        await trainer._step()
        assert trainer._control.target == Simulation(0.0)
        press(button)
        assert trainer._wake.is_set()
        await trainer._step()
        assert trainer._control.target.gradient_pct > 5


class TestGearOptions:
    @pytest.fixture
    def run(self, monkeypatch):
        started: list = []

        async def fake_run_bridge(*_args, drivetrain=None, **_kwargs) -> None:
            started.append(drivetrain)

        monkeypatch.setattr(server, "_run_bridge", fake_run_bridge)
        monkeypatch.setattr(server, "_configure_logging", lambda _verbose: None)

        def invoke(*args: str):
            result = CliRunner().invoke(server.main, ["--simulate", *args])
            return result, started[-1] if started else None

        return invoke

    def test_teeth_or_ratios(self, run):
        result, drivetrain = run("--gear-ratios", "50/11, 34/34,2.5")
        assert result.exit_code == 0, result.output
        assert drivetrain.ratios == (1.0, 2.5, 50 / 11)

    @pytest.mark.parametrize("ratios", ["", "2", "50/0,2", "big,small", "1,99"])
    def test_nonsense_is_refused(self, run, ratios):
        result, _ = run("--gear-ratios", ratios)
        assert result.exit_code == 2
        assert "--gear-ratios" in result.output


class TestDevicesEndToEnd:
    @pytest.fixture
    def bluetooth(self, monkeypatch) -> FakeBluetooth:
        fake = FakeBluetooth(monkeypatch)
        fake.add("HR", "Strap", {"hr"})
        fake.add("KICKR", "Trainer", {"trainer", "power", "cadence"})
        monkeypatch.setattr(server, "DEVICES_PERIOD_S", 0.01)
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.01)
        return fake

    @pytest.fixture
    async def start(self, tmp_path):
        """Start a bridge; again to restart it. Returns its URL."""
        running: list[asyncio.Task] = []

        async def stop() -> None:
            for task in running:
                task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
            running.clear()

        async def start(**kwargs) -> str:
            await stop()
            port = _free_port()
            kwargs = kwargs or {"store": PairingStore(tmp_path / "paired.json")}
            running.append(asyncio.create_task(server._run_bridge([], "127.0.0.1", port, **kwargs)))
            url = f"ws://127.0.0.1:{port}"
            await _wait_until_listening(url)
            return url

        yield start
        await stop()

    @staticmethod
    async def _device(ws, id_: str, *, remembered: bool | None = None, **expected) -> dict:
        """The next snapshot in which the device looks as expected."""

        def matches(data: dict) -> bool:
            return any(
                d["id"] == id_ and all(d[k] == v for k, v in expected.items())
                for d in data["devices"]
            )

        msg = await _next_of_type(ws, "sensor.discovered", where=matches)
        parse_any(msg)
        assert remembered in (None, msg["data"]["remembered"])
        return next(d for d in msg["data"]["devices"] if d["id"] == id_)

    async def test_pair_restart_and_forget(self, bluetooth, start):
        strap = bluetooth.devices["HR"]
        async with websockets.connect(await start()) as ws:
            first = (await _next_of_type(ws, "sensor.discovered"))["data"]
            assert first == {"devices": [], "scanning": False, "remembered": True}

            await ws.send(_msg("control.start_scan", {}))
            found = await self._device(ws, "KICKR", state="available")
            assert found["kind"] == "trainer"
            assert found["roles"] == ["trainer", "power_meter", "cadence"]
            assert found["services"] == ["ftms", "cycling_power", "cycling_speed_cadence"]

            for id_, role in (("HR", "heart_rate"), ("KICKR", "trainer")):
                await ws.send(_msg("control.connect_device", {"id": id_, "role": role}))
                device = await self._device(ws, id_, state="connected")
                assert device["connected"] is True
                assert device["active_roles"] == [role]

            await ws.send(_msg("control.stop_scan", {}))
            await _next_of_type(ws, "sensor.discovered", where=lambda d: not d["scanning"])

            strap.notify("hr", b"\x00\x8e")
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["hr_bpm"] == 142)
            await ws.send(_msg("session.start", {"rider_mass_kg": 78.0, "bike_mass_kg": 8.5}))
            await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 220}))
            await bluetooth.devices["KICKR"].wait_for(b"\x05\xdc\x00")

        async with websockets.connect(await start()) as ws:
            both = await _next_of_type(
                ws,
                "sensor.discovered",
                where=lambda d: [x["state"] for x in d["devices"]] == ["connected"] * 2,
            )
            assert [d["name"] for d in both["data"]["devices"]] == ["Strap", "Trainer"]
            strap.notify("hr", b"\x00\x8e")
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["hr_bpm"] == 142)

            await ws.send(_msg("control.disconnect_device", {"id": "HR"}))
            await self._device(ws, "HR", state="available", active_roles=[])
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["hr_bpm"] is None)

        async with websockets.connect(await start()) as ws:
            data = (await _next_of_type(ws, "sensor.discovered"))["data"]
            assert [d["id"] for d in data["devices"]] == ["KICKR"]

    async def test_second_bridge_leaves_the_devices_to_the_first(
        self, bluetooth, tmp_path, monkeypatch
    ):
        monkeypatch.setattr(server, "_configure_logging", lambda _verbose: None)
        paired = tmp_path / "paired.json"
        PairingStore(paired).save(
            [Pairing(address="KICKR", roles=["trainer"], services=["trainer"])]
        )
        with socket.socket() as first:
            first.bind(("127.0.0.1", 0))
            first.listen()
            port = str(first.getsockname()[1])
            args = ["--paired-devices", str(paired), "--port", port, "--remote", "off"]
            result = await asyncio.to_thread(CliRunner().invoke, server.main, args)
        assert result.exit_code == 1
        assert f"port {port} is already in use" in result.output
        assert bluetooth.targets == []

    async def test_scan_failure_reaches_the_client(self, bluetooth, start):
        bluetooth.turn_off()
        async with websockets.connect(await start()) as ws:
            await ws.send(_msg("control.start_scan", {"duration_s": 5}))
            err = (await _next_of_type(ws, "error"))["data"]
            assert (err["code"], err["ref_type"]) == ("not_ready", "control.start_scan")
            assert "Bluetooth is turned off" in err["message"]

    async def test_scan_ends_when_the_last_client_leaves(self, bluetooth, start):
        url = await start()
        async with websockets.connect(url) as ws:
            await ws.send(_msg("control.start_scan", {"duration_s": 60}))
            await _next_of_type(ws, "sensor.discovered", where=lambda d: d["scanning"])
            assert bluetooth.scanners == 1
        async with asyncio.timeout(2):
            while True:
                if bluetooth.scanners == 0:
                    break
                await asyncio.sleep(0.005)

    async def test_simulated_devices_can_be_paired_too(self, start, monkeypatch):
        monkeypatch.setattr(server, "DEVICES_PERIOD_S", 0.01)
        monkeypatch.setattr(sim, "CONNECT_S", 0.02)
        monkeypatch.setattr(sim, "PERIOD_S", 0.05)

        def no_bluetooth(*_args, **_kwargs):
            raise AssertionError("--simulate must not touch Bluetooth")

        monkeypatch.setattr(ble, "BleakClient", no_bluetooth)
        monkeypatch.setattr(ble, "BleakScanner", no_bluetooth)
        url = await start(simulated_rider=SimulatedRider(seed=1, warmup_s=0))
        async with websockets.connect(url) as ws:
            # The first snapshot may well be the one that says so: on a busy machine
            # the trainer has connected before this client does, and nothing follows.
            trainer = await self._device(
                ws, "simulated-trainer", remembered=False, state="connected"
            )
            assert trainer["roles"] == ["trainer", "power_meter", "cadence"]
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["power_w"] > 0)

            await ws.send(_msg("control.disconnect_device", {"id": "simulated-hr"}))
            await self._device(ws, "simulated-hr", state="available")
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["hr_bpm"] is None)

            await ws.send(_msg("control.start_scan", {}))
            await self._device(ws, "simulated-hr", state="available", rssi=-61)
            await ws.send(
                _msg("control.connect_device", {"id": "simulated-hr", "role": "heart_rate"})
            )
            await self._device(ws, "simulated-hr", state="connecting")
            await self._device(ws, "simulated-hr", state="connected")
            await _next_of_type(ws, "telemetry.state", where=lambda d: d["hr_bpm"] is not None)
