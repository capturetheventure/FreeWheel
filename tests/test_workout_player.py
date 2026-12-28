"""The workout under way: `WorkoutPlayer` by itself, on the real trainer driver,
and through the whole bridge, from a client's message to the trainer's bytes."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json

import fitdecode
import pytest
import websockets

from bridge import server
from bridge import trainer as bridge_trainer
from bridge.messages import parse_any
from bridge.session import RideSession
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from bridge.workout_player import WorkoutPlayer
from sensors import ble
from sensors.control import Simulation, TargetPower, TrainerControl, TrainerRefusedError
from tests.fake_trainer import FakeTrainer, sim_bytes
from tests.test_server import _free_port, _msg, _next_of_type, _wait_until_listening, _workouts_desk
from tests.test_trainer_control import erg_bytes
from tests.test_workouts import zwo
from workouts import FtpTest, Workout
from workouts.model import free, intervals, ramp, steady

SHORT = Workout(
    "short", "Short", (steady(20, 0.5), *intervals(2, (30, 1.0), (10, 0.5)), free(20), steady(5, 1))
)


def playing(workout: Workout = SHORT, ftp_w: int = 200) -> WorkoutPlayer:
    player = WorkoutPlayer()
    player.choose(workout)
    player.start(ftp_w)
    return player


def ride(player: WorkoutPlayer, until_s: float, power_w: float | None = None, dt: float = 0.05):
    """As the bridge does. Holds the target unless told otherwise."""
    since = player._now_s
    steps = max(1, round((until_s - since) / dt))
    for step in range(1, steps + 1):
        t = since + (until_s - since) * step / steps
        target = player.target_w or 0
        player.advance(t, target if power_w is None else power_w)


class TestPlayer:
    def test_goes_through_the_segments(self):
        player = playing()
        seen = []
        for second in range(125):
            ride(player, second)
            if not seen or seen[-1][1] != player.target_w:
                seen.append((second, player.target_w))
        assert seen == [
            *[(0, 100), (20, 200), (50, 100), (60, 200), (90, 100), (100, None), (120, 200)]
        ]
        ride(player, 125)
        assert (player.snapshot().state, player.target_w) == ("finished", None)

    def test_tells_what_is_left_and_what_comes(self):
        player = playing()
        ride(player, 18.5)
        state = player.snapshot()
        assert (state.segment, state.target_w, state.next_target_w) == (0, 100, 200)
        assert (state.segment_left_s, state.workout_left_s) == (2, 107)
        ride(player, 122)
        assert player.snapshot().next_target_w is None

    def test_late_ticks_do_not_add_up(self):
        player = playing()
        ride(player, 61, dt=0.9)
        state = player.snapshot()
        assert (state.segment, state.segment_left_s) == (3, 29)

    def test_a_long_gap_crosses_several_segments(self):
        player = playing()
        assert player.advance(95, 100)
        assert player.snapshot().segment == 4

    def test_skip(self):
        player = playing()
        ride(player, 5)
        assert player.skip(0)
        assert (player.target_w, player.snapshot().segment_left_s) == (200, 30)
        assert not player.skip(0)  # pressed twice, or in two windows
        assert player.snapshot().segment == 1
        for segment in range(1, 7):
            assert player.skip(segment)
        assert player.snapshot().state == "finished"
        assert not player.skip(6)
        assert (player.result().completed, player.result().skipped) == (True, 7)

    def test_intensity_scales_everything_but_the_road(self):
        player = playing()
        assert player.shift(5)
        assert (player.snapshot().intensity_pct, player.target_w) == (110, 110)
        assert player.snapshot().next_target_w == 220
        player.shift(100)
        assert player.snapshot().intensity_pct == 150
        player.shift(-100)
        assert player.snapshot().intensity_pct == 50
        ride(player, 105)
        assert not player.shift(1)  # gears
        assert player.snapshot().intensity_pct == 50

    def test_leave(self):
        player = playing()
        ride(player, 30)
        assert player.leave()
        assert not player.leave()
        assert (player.snapshot().state, player.target_w) == ("left", None)
        assert not player.advance(60, 100)
        result = player.result()
        assert (result.completed, len(result.parts)) == (False, 2)

    def test_without_a_workout_there_is_nothing(self):
        player = WorkoutPlayer()
        player.start(200)
        assert not player.advance(1, 100)
        assert not player.shift(1)
        assert (player.result(), player.snapshot().state) == (None, "none")


class TestResult:
    def test_held(self):
        player = playing()
        ride(player, 125)
        result = player.result()
        assert (result.completed, result.skipped) == (True, 0)
        assert result.held_pct == 100
        assert [p.target_w for p in result.parts] == [100, 200, 100, 200, 100, None, 200]
        assert result.parts[1].power_w == pytest.approx(200, abs=1)

    def test_not_held(self):
        player = playing()
        ride(player, 50, power_w=100)
        # The first segment's was right, the second's wasn't, each after settling.
        assert player.result().held_pct == pytest.approx(100 * 10 / 30, abs=1)

    def test_ftp_from_the_best_minute_of_a_test(self):
        steps = tuple(steady(60, 0.5 + 0.1 * i) for i in range(10))
        workout = Workout("t", "Test", (steady(60, 2.0), *steps), test=FtpTest(1, 0.75))
        player = playing(workout)
        ride(player, 300)
        assert player.result().suggested_ftp_w is None  # too early to tell
        ride(player, 60 + 7 * 60)
        player.leave()
        assert player.result().suggested_ftp_w == pytest.approx(0.75 * 1.1 * 200, abs=1)
        assert playing().result().suggested_ftp_w is None

    def test_no_ftp_from_a_test_with_steps_left_out(self):
        steps = tuple(steady(60, 0.5 + 0.1 * i) for i in range(10))
        workout = Workout("t", "Test", (steady(60, 0.5), *steps), test=FtpTest(1, 0.75))
        player = playing(workout)
        player.skip(0)  # the warm-up doesn't matter
        ride(player, 400)
        assert player.result().suggested_ftp_w is not None
        player.skip(7)
        ride(player, 500)
        assert player.result().suggested_ftp_w is None


class TestDriving:
    """What the driver wants of a trainer that isn't there, step by step."""

    @pytest.fixture
    def rig(self, tmp_path):
        state = FusedState()
        session = RideSession(state, tmp_path)
        trainer = TrainerDriver(state, TrainerControl(), ride=lambda: session.state)
        desk = _workouts_desk(state, session, trainer)
        state.set_gradient(5.0)

        async def go(until_s: float):
            while state.ride_time_s < until_s - 1e-9:
                state.ride_time_s = min(state.ride_time_s + 0.25, until_s)
                session.tick()
                desk.tick()
            await trainer._step()
            return trainer._control.target

        def begin(workout: Workout = SHORT):
            desk._player.choose(workout)
            session.start(75, 8)
            trainer.ride_started()
            desk.ride_started(200)

        return session, trainer, desk, begin, go

    async def test_flat_before_paused_and_afterwards(self, rig):
        session, trainer, desk, begin, go = rig
        desk._player.choose(SHORT)
        await trainer._step()
        assert trainer._control.target == Simulation(0.0)
        begin()
        assert await go(1) == TargetPower(100)
        assert trainer.snapshot().mode == "erg"

        session.pause()
        assert await go(1) == Simulation(0.0)
        desk.shift(5)  # may be changed meanwhile, and is felt afterwards
        assert await go(1) == Simulation(0.0)
        session.resume()
        assert await go(1) == TargetPower(110)

        session.stop(save=False)
        assert await go(1) == Simulation(0.0)  # before anybody told the driver
        desk.ride_finished()
        trainer.ride_finished()
        assert trainer.snapshot().mode == "sim"
        assert desk.snapshot().state == "none"
        session.start(75, 8)  # the next ride is free of it
        trainer.ride_started()
        assert desk.ride_started(200) is None
        assert (await go(1)).gradient_pct == pytest.approx(5.0)

    async def test_free_segment_and_the_end_are_the_road_with_gears(self, rig):
        _, trainer, desk, begin, go = rig
        begin()
        await go(20)
        trainer.shift_gear(3)  # the simulated rider's shifter does nothing in ERG
        assert trainer.gear == 12
        assert (await go(105)).gradient_pct == pytest.approx(5.0)
        assert not desk.shift(1)
        trainer.shift_gear(3)
        assert trainer.gear == 15
        assert await go(121) == TargetPower(200)
        assert (await go(126)).gradient_pct > 5.0

    async def test_long_ramp_takes_few_writes(self, rig):
        _, _, _, begin, go = rig
        begin(Workout("r", "R", (ramp(600, 0.4, 0.9),)))
        targets = []
        for second in range(600):
            target = await go(second + 0.5)
            if not targets or targets[-1] != target:
                targets.append(target)
        assert len(targets) == 21

    async def test_laps(self, rig):
        session, _, desk, begin, go = rig
        begin()
        await go(25)
        desk._player.skip(1)
        session.next_lap()
        await go(30)
        laps = [s.lap for s in session._recorder.samples]
        assert laps == [0] * 21 + [1] * 5 + [2] * 5


class TestRefusal:
    async def test_the_same_target_is_tried_again_after_a_free_part(self, monkeypatch):
        """And while it is refused, the road is followed."""
        control = TrainerControl()
        monkeypatch.setattr(TrainerControl, "ready", True)
        asked = []

        async def apply(target):
            asked.append(target)
            if isinstance(target, TargetPower):
                raise TrainerRefusedError("no")
            control.applied = target

        monkeypatch.setattr(control, "apply", apply)
        state = FusedState()
        driver = TrainerDriver(state, control, ride=lambda: "riding")
        for watts, gradient in ((None, 4.0), (150, 4.0), (None, 4.0), (150, 4.0), (150, 9.0)):
            state.set_gradient(gradient)
            driver.hold_for_workout(watts)
            await driver._step()
            await driver._step()
        assert asked == [Simulation(4.0), TargetPower(150), TargetPower(150), Simulation(9.0)]

    @pytest.mark.parametrize(
        ("answer", "asked"),
        [
            # No to this target: the next one may be fine.
            (0x03, [erg_bytes(150), sim_bytes(4.0), erg_bytes(160)]),
            # No to any: "op code not supported".
            (0x02, [erg_bytes(150), sim_bytes(4.0)]),
        ],
    )
    async def test_the_road_takes_over_and_the_rider_hears_of_it_once(
        self, monkeypatch, answer, asked
    ):
        fake = FakeTrainer()
        fake.answers[0x05] = answer
        monkeypatch.setattr(ble, "BleakClient", fake.client)
        control = TrainerControl()
        stream = asyncio.create_task(ble.stream("AA", "trainer", lambda _r: None, control=control))
        async with asyncio.timeout(2):
            while True:
                if control.ready:
                    break
                await asyncio.sleep(0.001)
        state = FusedState()
        state.set_gradient(4.0)
        driver = TrainerDriver(state, control, ride=lambda: "riding")
        reasons: list[str] = []
        for watts in (150, 150, 160):
            driver.hold_for_workout(watts, reasons.append)
            await driver._step()
            await driver._step()
            assert driver.snapshot().mode == "sim"
        # Not asked twice, and what the trainer has kept isn't sent again.
        assert fake.targets == asked
        assert len(reasons) == 1
        fake.answers.clear()
        driver.hold_for_workout(170, reasons.append)
        await driver._step()
        assert fake.targets[-1] == (erg_bytes(170) if answer == 0x03 else sim_bytes(4.0))
        stream.cancel()
        await asyncio.gather(stream, return_exceptions=True)


class TestEndToEnd:
    START = _msg("session.start", {"rider_mass_kg": 75, "bike_mass_kg": 8, "ftp_w": 200})
    FILE = zwo(
        '<SteadyState Duration="1" Power="0.5"/><SteadyState Duration="600" Power="1"/>'
        '<FreeRide Duration="600"/><SteadyState Duration="1" Power="5e-1"/>'
    )

    @pytest.fixture
    async def bridge(self, monkeypatch, tmp_path):
        trainer = FakeTrainer()
        monkeypatch.setattr(ble, "BleakClient", trainer.client)
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.01)
        port = _free_port()
        task = asyncio.create_task(
            server._run_bridge(
                [{"address": "AA", "service": "trainer"}],
                "127.0.0.1",
                port,
                rides_dir=tmp_path / "rides",
                workouts_dir=tmp_path / "workouts",
            )
        )
        url = f"ws://127.0.0.1:{port}"
        await _wait_until_listening(url)
        async with contextlib.AsyncExitStack() as sockets:

            async def connect():
                return await sockets.enter_async_context(websockets.connect(url, max_queue=None))

            ws = await connect()
            await _next_of_type(ws, "trainer.state", where=lambda d: d["controllable"])
            yield trainer, ws, connect, tmp_path
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert trainer.targets[-1] == sim_bytes(0.0)  # however the test left it

    async def _choose_own(self, ws) -> str:
        content = base64.b64encode(self.FILE).decode()
        await ws.send(_msg("workouts.add", {"file_name": "mine.zwo", "content": content}))
        added = await _next_of_type(ws, "workouts.added")
        parse_any(added)
        workout_id = added["data"]["workout_id"]
        await ws.send(_msg("workouts.select", {"workout_id": workout_id}))
        state = await _next_of_type(ws, "workout.state", where=lambda d: d["state"] == "chosen")
        assert state["data"]["workout_id"] == workout_id
        return workout_id

    async def test_a_whole_ride(self, bridge):
        trainer, ws, connect, tmp_path = bridge
        workout_id = await self._choose_own(ws)
        assert set(trainer.targets) == {sim_bytes(0.0)}  # choosing isn't riding

        await ws.send(self.START)
        await trainer.wait_for(erg_bytes(100))
        await trainer.wait_for(erg_bytes(200))

        # A page that is loaded again knows everything.
        again = await connect()
        listed = await _next_of_type(again, "workouts.list")
        parse_any(listed)
        assert workout_id in [w["id"] for w in listed["data"]["workouts"]]
        state = await _next_of_type(again, "workout.state")
        parse_any(state)
        assert (state["data"]["state"], state["data"]["segment"]) == ("running", 1)

        await ws.send(_msg("control.shift", {"steps": 2}))
        await trainer.wait_for(erg_bytes(208))
        for refused in (
            _msg("control.set_resistance", {"mode": "erg", "erg_watts": 90}),
            _msg("workouts.select", {"workout_id": None}),
            _msg("workouts.remove", {"workout_id": workout_id}),
        ):
            await ws.send(refused)
            error = await _next_of_type(ws, "error")
            assert error["data"]["code"] == "not_ready"
            assert error["data"]["ref_type"] == json.loads(refused)["type"]
        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 6.0}))

        await ws.send(_msg("session.pause", {}))
        await trainer.wait_for(sim_bytes(0.0))
        await ws.send(_msg("session.resume", {}))
        await trainer.wait_for(erg_bytes(208))
        await ws.send(_msg("workouts.skip", {"segment": 1}))
        await trainer.wait_for(sim_bytes(6.0))
        await ws.send(_msg("workouts.skip", {"segment": 2}))
        await trainer.wait_for(erg_bytes(104))
        await trainer.wait_for(sim_bytes(6.0))  # it is over, the ride goes on
        await asyncio.sleep(1.1)

        await ws.send(_msg("session.stop", {"save": True}))
        summary = await _next_of_type(ws, "session.summary")
        parse_any(summary)
        workout = summary["data"]["workout"]
        assert (workout["name"], workout["completed"]) == ("Evening Legs", True)
        assert (workout["ftp_w"], workout["intensity_pct"]) == (200, 104)
        ride = await _next_of_type(ws, "rides.updated")
        assert ride["data"]["workout"] == workout
        await trainer.wait_for(sim_bytes(0.0))
        await _next_of_type(ws, "workout.state", where=lambda d: d["state"] == "none")

        [file] = (tmp_path / "rides").glob("*.fit")
        with fitdecode.FitReader(file) as fit:
            laps = [f for f in fit if isinstance(f, fitdecode.FitDataMessage) and f.name == "lap"]
        assert len(laps) >= 3

    async def test_erg_asked_for_just_before_the_ride_is_not_in_it(self, bridge):
        trainer, ws, _, _ = bridge
        file = zwo('<FreeRide Duration="600"/><SteadyState Duration="60" Power="1"/>')
        content = base64.b64encode(file).decode()
        await ws.send(_msg("workouts.add", {"file_name": "free.zwo", "content": content}))
        workout_id = (await _next_of_type(ws, "workouts.added"))["data"]["workout_id"]
        await ws.send(_msg("workouts.select", {"workout_id": workout_id}))
        # Together, so that the ride starts before the trainer's next turn.
        await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 300}))
        await ws.send(self.START)
        assert "needs a ride" in (await _next_of_type(ws, "error"))["data"]["message"]
        await ws.send(_msg("control.set_resistance", {"mode": "sim", "gradient_pct": 6.0}))
        await trainer.wait_for(sim_bytes(6.0))
        assert erg_bytes(300) not in trainer.targets

    async def test_goes_on_without_a_browser_and_ends_with_the_bridge(self, bridge):
        trainer, ws, _, _ = bridge
        await self._choose_own(ws)
        await ws.send(self.START)
        await trainer.wait_for(erg_bytes(100))
        await ws.close()
        await trainer.wait_for(erg_bytes(200))

    async def test_leaving(self, bridge):
        trainer, ws, _, _ = bridge
        await self._choose_own(ws)
        await ws.send(self.START)
        await trainer.wait_for(erg_bytes(100))
        await ws.send(_msg("workouts.leave", {}))
        await trainer.wait_for(sim_bytes(0.0))
        await ws.send(_msg("control.set_resistance", {"mode": "erg", "erg_watts": 90}))
        await trainer.wait_for(erg_bytes(90))
        await ws.send(_msg("session.stop", {"save": False}))
        summary = await _next_of_type(ws, "session.summary")
        assert summary["data"]["workout"]["completed"] is False
        await trainer.wait_for(sim_bytes(0.0))

    async def test_finishing_the_ride_in_the_middle_leaves_the_trainer_flat(self, bridge):
        trainer, ws, _, _ = bridge
        await self._choose_own(ws)
        await ws.send(self.START)
        await trainer.wait_for(erg_bytes(200))
        await ws.send(_msg("session.stop", {"save": True}))
        await trainer.wait_for(sim_bytes(0.0))
        await asyncio.sleep(0.1)
        assert trainer.targets[-1] == sim_bytes(0.0)
        # The next ride doesn't pick it up again.
        await ws.send(self.START)
        await asyncio.sleep(0.1)
        assert trainer.targets[-1] == sim_bytes(0.0)

    async def test_a_trainer_that_comes_back_gets_what_is_due(self, bridge):
        trainer, ws, _, _ = bridge
        await self._choose_own(ws)
        await ws.send(self.START)
        await trainer.wait_for(erg_bytes(100))
        await asyncio.sleep(0.4)  # it takes a second to come back
        trainer.requests.clear()
        trainer._seen = 0
        trainer.drop_connection()
        async with asyncio.timeout(6):
            while True:
                if trainer.targets:
                    break
                await asyncio.sleep(0.01)
        assert trainer.targets == [erg_bytes(200)]

    async def test_bad_requests(self, bridge):
        _, ws, _, tmp_path = bridge

        async def refused(type_: str, data: dict) -> str:
            await ws.send(_msg(type_, data))
            error = (await _next_of_type(ws, "error"))["data"]
            assert (error["code"], error["ref_type"]) == ("not_ready", type_)
            return error["message"]

        assert "isn't there" in await refused("workouts.select", {"workout_id": "nope"})
        assert "yourself" in await refused("workouts.remove", {"workout_id": "easy-spin"})
        assert "base64" in await refused("workouts.add", {"file_name": "x", "content": "*"})
        bad = base64.b64encode(b"<gpx/>").decode()
        assert ".zwo" in await refused("workouts.add", {"file_name": "x", "content": bad})
        assert not (tmp_path / "workouts").exists()
        await ws.send(_msg("workouts.skip", {"segment": 0}))  # nothing to skip or leave
        await ws.send(_msg("workouts.leave", {}))

        await ws.send(_msg("workouts.select", {"workout_id": "easy-spin"}))
        await ws.send(_msg("session.start", {"rider_mass_kg": 75, "bike_mass_kg": 8}))
        error = (await _next_of_type(ws, "error"))["data"]
        assert (error["code"], error["ref_type"]) == ("validation", "session.start")
        assert "FTP" in error["message"]
