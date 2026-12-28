"""The control path against a fake trainer: `sensors.control.TrainerControl`
running inside the real `sensors.ble.stream`, and `bridge.trainer.TrainerDriver`
on top of it."""

from __future__ import annotations

import asyncio
import time
from contextlib import suppress

import pytest
from bleak.exc import BleakError

from bridge import trainer as bridge_trainer
from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from routes import build_route
from routes.gpx import TrackPoint
from sensors import ble
from sensors import control as control_module
from sensors.control import (
    Simulation,
    TargetPower,
    TrainerControl,
    TrainerControlError,
    TrainerInfo,
    TrainerRefusedError,
)
from sensors.profiles import device_info
from sensors.profiles import ftms_control as fc
from tests.fake_trainer import SILENT, FakeTrainer, sim_bytes

REQUEST_CONTROL = b"\x00"
START = b"\x07"


def erg_bytes(watts: int) -> bytes:
    return b"\x05" + watts.to_bytes(2, "little", signed=True)


async def until(condition) -> None:
    async with asyncio.timeout(2):
        while True:
            if condition():
                return
            await asyncio.sleep(0.001)


@pytest.fixture
def trainer(monkeypatch) -> FakeTrainer:
    fake = FakeTrainer()
    monkeypatch.setattr(ble, "BleakClient", fake.client)
    monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 0.01)
    monkeypatch.setattr(control_module, "RESPONSE_TIMEOUT_S", 0.05)
    monkeypatch.setattr(control_module, "SETUP_TIMEOUT_S", 0.05)
    monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 0.05)
    monkeypatch.setattr(control_module, "RETRY_MAX_S", 0.05)
    monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.005)
    return fake


@pytest.fixture
async def connect(trainer):
    """Start `ble.stream` on the fake trainer; readings land in the list."""
    tasks = []

    def start(control: TrainerControl | None) -> list[dict]:
        readings: list[dict] = []
        tasks.append(
            asyncio.create_task(ble.stream("AA", "trainer", readings.append, control=control))
        )
        return readings

    yield start
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


@pytest.fixture
async def control(trainer, connect) -> TrainerControl:
    control = TrainerControl()
    control.readings = connect(control)
    await until(lambda: control.ready)
    return control


class TestConnection:
    async def test_without_control_nothing_is_written(self, trainer, connect):
        readings = connect(None)
        await until(lambda: trainer.connections == 1)
        await asyncio.sleep(0.02)
        trainer.notify_speed_kmh(30)
        assert readings[0]["instantaneous_speed_kmh"] == 30
        assert trainer.requests == []

    async def test_takes_control_before_anything_else(self, trainer, control):
        assert trainer.requests == [REQUEST_CONTROL, START]

    async def test_target_set_while_disconnected_is_applied_on_connect(self, trainer, connect):
        control = TrainerControl()
        control.target = TargetPower(180)
        connect(control)
        await until(lambda: control.ready)
        assert trainer.requests == [REQUEST_CONTROL, START, erg_bytes(180)]

    async def test_reconnect_takes_control_again_and_reapplies(self, trainer, control):
        await control.apply(TargetPower(220))
        trainer.requests.clear()
        trainer.drop_connection()
        await until(lambda: not control.ready)
        with pytest.raises(TrainerControlError, match="No controllable trainer"):
            await control.apply(TargetPower(100))
        await until(lambda: control.ready)
        assert trainer.connections == 2
        assert trainer.requests == [REQUEST_CONTROL, START, erg_bytes(220)]

    async def test_already_started_is_not_a_failure(self, trainer, connect):
        trainer.answers[0x07] = 0x04
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)

    async def test_no_control_point_leaves_telemetry_alone(self, trainer, connect):
        trainer.has_control_point = False
        control = TrainerControl()
        readings = connect(control)
        await until(lambda: trainer.connections == 1)
        await asyncio.sleep(0.02)
        assert not control.ready
        trainer.notify_speed_kmh(30)
        assert len(readings) == 1

    async def test_missing_capabilities_do_not_prevent_control(self, trainer, connect):
        trainer.readable.clear()
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        await control.apply(TargetPower(900))  # no known range, so not clamped
        assert trainer.targets == [erg_bytes(900)]

    async def test_refused_control_is_asked_for_again_later(self, trainer, connect):
        trainer.answers[0x00] = 0x04
        control = TrainerControl()
        connect(control)
        await until(lambda: len(trainer.requests) >= 1)
        await asyncio.sleep(0.01)
        assert not control.ready
        trainer.answers.clear()
        await until(lambda: control.ready)
        assert trainer.connections == 1

    @pytest.mark.parametrize("error", [TimeoutError(), BleakError("denied"), AssertionError()])
    async def test_failed_subscription_is_tried_again_later(self, trainer, connect, error):
        # E.g. nobody answered the pairing dialog in time.
        trainer.subscribe_errors = [error]
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        assert trainer.connections == 1

    async def test_control_lost_status_leads_to_retaking_it(self, trainer, control):
        await control.apply(Simulation(3.0))
        trainer.take_control_away(notify=True)
        await until(lambda: not control.ready)
        await until(lambda: control.ready)
        assert trainer.targets == [sim_bytes(3.0)] * 2


class TestTakingControl:
    async def test_a_trainer_that_ignores_start_is_driven_all_the_same(self, trainer, connect):
        trainer.answers[0x07] = SILENT
        control = TrainerControl()
        control.target = Simulation(4.0)
        connect(control)
        await until(lambda: control.ready)
        assert trainer.requests == [REQUEST_CONTROL, START, sim_bytes(4.0)]
        await control.apply(TargetPower(200))

    async def test_a_lost_answer_does_not_leave_the_resistance_stuck(
        self, trainer, control, monkeypatch
    ):
        monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 30)
        monkeypatch.setattr(control_module, "RETRY_MAX_S", 30)
        await control.apply(Simulation(1.0))
        trainer.answers[0x11] = SILENT
        with pytest.raises(TrainerControlError, match="did not answer"):
            await control.apply(Simulation(6.0))
        trainer.answers.clear()
        await until(lambda: control.ready)

    async def test_control_taken_away_is_taken_back_at_once(self, trainer, control, monkeypatch):
        monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 30)
        monkeypatch.setattr(control_module, "RETRY_MAX_S", 30)
        trainer.take_control_away(notify=True)
        await until(lambda: not control.ready)
        await until(lambda: control.ready)

    async def test_a_trainer_that_keeps_failing_is_asked_less_and_less(
        self, trainer, connect, monkeypatch
    ):
        monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 0.02)
        monkeypatch.setattr(control_module, "RETRY_MAX_S", 10)
        trainer.answers[0x00] = 0x04
        connect(TrainerControl())
        await asyncio.sleep(0.25)  # at 0, 0, 20, 60, 140 (and 300) ms
        assert 3 <= len(trainer.requests) <= 5

    async def test_control_refused_for_good_is_not_a_refused_target(self, trainer, control):
        # Somebody else has the trainer. This gradient is fine once it is ours again.
        trainer.take_control_away(notify=False)
        trainer.answers[0x00] = 0x05
        with pytest.raises(TrainerControlError) as e:
            await control.apply(Simulation(3.0))
        assert not isinstance(e.value, TrainerRefusedError)
        assert not control.ready
        trainer.answers.clear()
        await until(lambda: control.ready)

    @pytest.mark.parametrize("error", [BleakError("no"), AssertionError(), ValueError("no")])
    async def test_nothing_optional_can_prevent_control(self, trainer, connect, error):
        trainer.read_error = error
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        assert control.power_range is None

    async def test_reads_that_hang_do_not_hold_control_up(self, trainer, connect, monkeypatch):
        monkeypatch.setattr(control_module, "SETUP_TIMEOUT_S", 30)
        monkeypatch.setattr(control_module, "OPTIONAL_TIMEOUT_S", 0.02)
        trainer.reads_hang = True
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)

    async def test_knows_model_and_firmware(self, trainer, connect):
        trainer.readable[device_info.CHARACTERISTICS["model"]] = b"D500V2\0\0"
        trainer.readable[device_info.CHARACTERISTICS["software"]] = b"1.06"
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        assert control.info == TrainerInfo(model="D500V2", firmware="1.06")

    async def test_d500v2(self, trainer, connect):
        """What a Van Rysel D500V2 answered, and a write it obeyed
        (Dj0ulo/mywhoosh-linux, issue 25). Its Nordic UART service comes after
        FTMS and can be written to as well; the fake fails on any write that
        doesn't go to the FTMS control point."""
        trainer.readable = {fc.FEATURE_UUID: bytes.fromhex("034000000ca00000")}
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        await control.apply(TargetPower(200))
        await control.apply(Simulation(0.2))
        # All but the rolling resistance (0x35 there), which is a free choice.
        assert trainer.targets == [erg_bytes(200), bytes.fromhex("11000014002833")]


class TestClosing:
    """A trainer keeps holding the last target after we are gone."""

    @pytest.fixture
    async def link(self, trainer):
        control = TrainerControl()
        link = asyncio.create_task(ble.stream("AA", "trainer", lambda _: None, control=control))
        await until(lambda: control.ready)
        yield control, link
        link.cancel()
        await asyncio.gather(link, return_exceptions=True)

    @pytest.mark.parametrize("target", [TargetPower(300), Simulation(12.0)])
    async def test_leaves_the_trainer_on_the_flat(self, trainer, link, target):
        control, task = link
        await control.apply(target)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert trainer.targets[-1] == sim_bytes(0.0)
        assert control.target == target  # for the next connection
        assert not control.ready

    async def test_also_while_it_has_stopped_answering(self, trainer, link, monkeypatch):
        monkeypatch.setattr(control_module, "RETRY_INITIAL_S", 30)
        monkeypatch.setattr(control_module, "RETRY_MAX_S", 30)
        control, task = link
        await control.apply(Simulation(12.0))
        trainer.answers.update({0x00: SILENT, 0x11: SILENT})
        with pytest.raises(TrainerControlError):
            await control.apply(Simulation(13.0))
        await until(lambda: trainer.requests[-1] == REQUEST_CONTROL)
        await asyncio.sleep(0.1)  # now in the long pause
        trainer.answers.clear()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert trainer.targets[-1] == sim_bytes(0.0)

    async def test_nothing_to_undo(self, trainer, link):
        _, task = link
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        assert trainer.targets == []

    async def test_a_silent_trainer_does_not_hold_it_up(self, trainer, link, monkeypatch):
        monkeypatch.setattr(control_module, "RESPONSE_TIMEOUT_S", 30)
        monkeypatch.setattr(control_module, "CLOSE_TIMEOUT_S", 0.02)
        control, task = link
        await control.apply(TargetPower(300))
        trainer.answers[0x11] = SILENT
        task.cancel()
        async with asyncio.timeout(1):
            await asyncio.gather(task, return_exceptions=True)

    async def test_waits_for_a_request_in_flight(self, trainer, link):
        control, task = link
        pending = asyncio.create_task(control.apply(TargetPower(300)))
        await trainer.wait_for(erg_bytes(300))
        task.cancel()
        await asyncio.gather(task, pending, return_exceptions=True)
        assert trainer.targets[-1] == sim_bytes(0.0)


class TestApply:
    async def test_refusal_raises_and_keeps_the_previous_target(self, trainer, control):
        await control.apply(Simulation(2.0))
        trainer.answers[0x05] = 0x03
        with pytest.raises(TrainerRefusedError, match="invalid parameter"):
            await control.apply(TargetPower(220))
        assert control.target == Simulation(2.0)
        assert control.ready  # a "no" is an answer; the link is fine

    async def test_silent_loss_of_control_is_repaired_at_once(self, trainer, control):
        trainer.take_control_away(notify=False)
        await control.apply(TargetPower(200))
        assert trainer.requests[-3:] == [erg_bytes(200), REQUEST_CONTROL, erg_bytes(200)]

    async def test_timeout_pauses_control_but_not_telemetry(self, trainer, control):
        await control.apply(Simulation(1.0))
        trainer.answers[0x05] = SILENT
        with pytest.raises(TrainerControlError, match="did not answer"):
            await control.apply(TargetPower(220))
        assert not control.ready

        trainer.notify_speed_kmh(30)
        assert len(control.readings) == 1
        # Recovers on the same connection, with the last acknowledged target.
        await until(lambda: control.ready)
        assert trainer.connections == 1
        assert trainer.targets[-1] == sim_bytes(1.0)

    async def test_disconnect_while_waiting_fails_promptly(self, trainer, control, monkeypatch):
        monkeypatch.setattr(control_module, "RESPONSE_TIMEOUT_S", 30)
        trainer.answers[0x05] = SILENT
        pending = asyncio.create_task(control.apply(TargetPower(220)))
        await trainer.wait_for(erg_bytes(220))
        trainer.drop_connection()
        with pytest.raises(TrainerControlError, match="disconnected"):
            async with asyncio.timeout(1):
                await pending

    async def test_malformed_and_stray_indications_are_ignored(self, trainer, control):
        # Truncated; not a response; a refusal of something else.
        trainer.noise = [b"\x80", b"\x05\xdc\x00", b"\x80\x11\x03"]
        await control.apply(TargetPower(220))
        assert control.applied == TargetPower(220)

    async def test_erg_is_clamped_to_the_trainers_range(self, trainer, control):
        await control.apply(TargetPower(2000))
        assert trainer.targets == [erg_bytes(800)]

    @pytest.mark.parametrize(("asked", "sent"), [(1e9, 40.0), (-1e9, -40.0)])
    async def test_absurd_gradient_is_clamped(self, trainer, control, asked, sent):
        await control.apply(Simulation(asked))
        assert trainer.targets == [sim_bytes(sent)]

    async def test_nan_gradient_never_reaches_the_trainer(self, trainer, control):
        with pytest.raises(TrainerRefusedError):
            await control.apply(Simulation(float("nan")))
        assert trainer.targets == []


@pytest.fixture
async def ride(trainer, control):
    """A running driver in simulation mode on the flat."""
    state = FusedState()
    driver = TrainerDriver(state, control, ride=lambda: "riding")
    task = asyncio.create_task(driver.run())
    await trainer.wait_for(sim_bytes(0.0))
    yield state, driver
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


class _Errors(list):
    async def __call__(self, reason: str) -> None:
        self.append(reason)


class TestDriver:
    async def test_follows_the_gradient_in_the_state(self, trainer, ride):
        state, _ = ride
        state.set_gradient(5.0)
        await trainer.wait_for(sim_bytes(5.0))
        state.set_gradient(5.1)  # exactly one step, 0.0999… in floats
        await trainer.wait_for(sim_bytes(5.1))

    async def test_changes_below_the_step_are_not_sent(self, trainer, ride):
        state, _ = ride
        state.set_gradient(0.09)
        await asyncio.sleep(0.05)
        assert trainer.targets == [sim_bytes(0.0)]

    async def test_slow_drift_is_sent_once_it_adds_up(self, trainer, ride):
        state, _ = ride
        for hundredths in range(1, 11):
            state.set_gradient(hundredths / 100)
            await asyncio.sleep(0.01)
        await trainer.wait_for(sim_bytes(0.1))
        assert trainer.targets == [sim_bytes(0.0), sim_bytes(0.1)]

    async def test_fast_changes_are_rate_limited(self, trainer, ride, monkeypatch):
        state, _ = ride
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 0.05)
        await asyncio.sleep(0.02)
        before = len(trainer.targets)
        started = asyncio.get_running_loop().time()
        for i in range(1, 101):  # every one of them big enough to send
            state.set_gradient(i / 5)
            await asyncio.sleep(0.001)
        elapsed = asyncio.get_running_loop().time() - started
        assert len(trainer.targets) - before <= elapsed / 0.05 + 1
        await trainer.wait_for(sim_bytes(20.0))  # and it ends on the latest

    async def test_erg_ignores_the_gradient_until_sim_is_asked_for(self, trainer, ride):
        state, driver = ride
        errors = _Errors()
        driver.request_erg(220, errors)
        await trainer.wait_for(erg_bytes(220))
        state.set_gradient(8.0)
        await asyncio.sleep(0.03)
        assert trainer.targets[-1] == erg_bytes(220)

        driver.follow_gradient()
        await trainer.wait_for(sim_bytes(8.0))
        assert errors == []

    async def test_sim_wins_over_an_erg_request_still_in_flight(self, trainer, ride):
        _, driver = ride
        driver.request_erg(220, _Errors())
        await trainer.wait_for(erg_bytes(220))  # written, not yet acknowledged
        driver.follow_gradient()
        await trainer.wait_for(sim_bytes(0.0))
        await asyncio.sleep(0.03)
        assert trainer.targets[-1] == sim_bytes(0.0)

    async def test_refused_erg_is_reported_and_sim_continues(self, trainer, ride):
        state, driver = ride
        trainer.answers[0x05] = 0x02
        errors = _Errors()
        driver.request_erg(220, errors)
        await until(lambda: errors)
        assert "op code not supported" in errors[0]
        state.set_gradient(3.0)
        await trainer.wait_for(sim_bytes(3.0))
        assert len(errors) == 1

    async def test_erg_timeout_is_reported_and_sim_is_restored(self, trainer, ride):
        _, driver = ride
        trainer.answers[0x05] = SILENT
        errors = _Errors()
        driver.request_erg(220, errors)
        await until(lambda: errors)
        assert "did not answer" in errors[0]
        # The trainer may have applied it regardless, so sim is sent again.
        await trainer.wait_for(erg_bytes(220))
        await trainer.wait_for(sim_bytes(0.0))

    async def test_refused_gradient_is_not_repeated(self, trainer, ride):
        state, _ = ride
        trainer.answers[0x11] = 0x03
        state.set_gradient(25.0)
        await trainer.wait_for(sim_bytes(25.0))
        await asyncio.sleep(0.05)
        assert trainer.targets.count(sim_bytes(25.0)) == 1
        trainer.answers.clear()
        state.set_gradient(12.0)
        await trainer.wait_for(sim_bytes(12.0))

    async def test_erg_survives_a_reconnect(self, trainer, control, ride):
        _, driver = ride
        driver.request_erg(220, _Errors())
        await until(lambda: control.applied == TargetPower(220))
        trainer.drop_connection()
        await until(lambda: trainer.connections == 2 and control.ready)
        assert trainer.targets[-2:] == [erg_bytes(220)] * 2

    async def test_leaving_erg_while_disconnected_never_resends_it(
        self, trainer, control, ride, monkeypatch
    ):
        state, driver = ride
        driver.request_erg(220, _Errors())
        await until(lambda: control.applied == TargetPower(220))
        monkeypatch.setattr(ble, "_RECONNECT_INITIAL_S", 0.05)
        trainer.requests.clear()
        trainer.drop_connection()
        state.set_gradient(4.0)
        driver.follow_gradient()
        await until(lambda: trainer.connections == 2 and control.ready)
        assert trainer.targets == [sim_bytes(4.0)]


class TestShifting:
    async def test_up_is_harder_down_is_easier_and_neutral_is_the_road(self, trainer, ride):
        state, driver = ride
        state.set_gradient(5.0)
        await trainer.wait_for(sim_bytes(5.0))
        errors = _Errors()
        for steps in (1, -2, 1):
            driver.shift(steps, errors)
            await until(lambda: driver._control.applied.gradient_pct == driver._felt_gradient_pct())
        up, down, back = (
            int.from_bytes(raw[3:5], "little", signed=True) / 100 for raw in trainer.targets[-3:]
        )
        assert up > 5.0 > down
        assert back == 5.0
        assert state.gradient_pct == 5.0  # the road itself doesn't change
        assert errors == []

    async def test_stops_at_the_first_and_last_gear(self, trainer, ride):
        _, driver = ride
        driver.shift(30, _Errors())
        assert driver.snapshot().gear == 24
        driver.shift(1, _Errors())
        assert driver.snapshot().gear == 24
        driver.shift(-1, _Errors())  # and doesn't have to come back from beyond
        assert driver.snapshot().gear == 23
        for _ in range(3):
            driver.shift(-30, _Errors())
        assert driver.snapshot().gear == 1

    async def test_a_shift_does_not_wait_for_the_next_round(self, trainer, ride, monkeypatch):
        _, driver = ride
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 30)
        monkeypatch.setattr(bridge_trainer, "MIN_PERIOD_S", 0.02)
        await asyncio.sleep(0.02)  # the loop is now in one of the long rounds
        driver.shift(1, _Errors())
        await trainer.wait_for(sim_bytes(0.47))

    async def test_shifts_in_quick_succession_collapse(self, trainer, ride, monkeypatch):
        _, driver = ride
        monkeypatch.setattr(bridge_trainer, "PERIOD_S", 30)
        monkeypatch.setattr(bridge_trainer, "MIN_PERIOD_S", 0.05)
        await asyncio.sleep(0.02)
        before, began = len(trainer.targets), time.monotonic()
        for _ in range(20):
            driver.shift(1, _Errors())
            driver.shift(-1, _Errors())
            driver.shift(1, _Errors())
            await asyncio.sleep(0.01)
        # By the clock: on Windows these sleeps take half as long again.
        most = (time.monotonic() - began) / 0.05 + 2
        assert len(trainer.targets) - before <= most
        await asyncio.sleep(0.15)
        assert driver._control.applied == Simulation(driver._felt_gradient_pct())

    async def test_gear_engages_when_the_trainer_connects(self, trainer, connect):
        control = TrainerControl()
        driver = TrainerDriver(FusedState(), control, ride=lambda: "riding")
        driver.shift(1, _Errors())
        await driver._step()
        connect(control)
        await trainer.wait_for(sim_bytes(0.47))

    async def test_difficulty_scales_a_course_and_nothing_else(self, trainer, ride):
        state, driver = ride
        driver.set_difficulty(50)
        state.set_gradient(6.0)  # a free ride: the rider asked for exactly this
        await trainer.wait_for(sim_bytes(6.0))
        points = [TrackPoint(i * 10 / 111_195, 0.0, 100 + 0.8 * i) for i in range(100)]
        state.change_route(build_route(points, id="r", name="R"))
        state.distance_m = 400
        assert state.gradient_pct == pytest.approx(8.0, abs=0.05)
        await trainer.wait_for(sim_bytes(driver._felt_gradient_pct()))
        assert driver._felt_gradient_pct() == pytest.approx(state.gradient_pct / 2)
        driver.request_erg(200, _Errors())
        await trainer.wait_for(erg_bytes(200))
        await until(lambda: driver.snapshot().erg_watts == 200)
        driver.set_difficulty(0)
        driver.follow_gradient()
        await trainer.wait_for(sim_bytes(0.0))
        assert erg_bytes(100) not in trainer.requests

    async def test_a_new_ride_starts_in_the_neutral_gear(self, trainer, ride):
        _, driver = ride
        driver.shift(5, _Errors())
        await trainer.wait_for(sim_bytes(driver._felt_gradient_pct()))
        driver.ride_started()
        await trainer.wait_for(sim_bytes(0.0))
        assert driver.snapshot().gear == 12

    async def test_in_erg_a_shift_moves_the_target(self, trainer, ride):
        _, driver = ride
        errors = _Errors()
        driver.request_erg(220, errors)
        driver.shift(1, errors)  # on top of the request the trainer hasn't seen yet
        await trainer.wait_for(erg_bytes(225))
        await until(lambda: driver.snapshot().erg_watts == 225)
        driver.shift(-3, errors)
        await trainer.wait_for(erg_bytes(210))
        assert driver.snapshot().gear == 12
        assert errors == []

    async def test_erg_shifts_stay_within_the_trainers_range(self, trainer, ride):
        _, driver = ride
        driver.request_erg(1500, _Errors())
        await until(lambda: driver.snapshot().erg_watts == 1500)
        assert driver.snapshot().erg_applied_watts == 800
        driver.shift(-1, _Errors())  # felt at once, although 1500 was asked for
        await trainer.wait_for(erg_bytes(795))
        driver.shift(30, _Errors())
        await trainer.wait_for(erg_bytes(800))
        await until(lambda: driver.snapshot().erg_watts == 800)

    async def test_shifting_only_the_gear_leaves_erg_alone(self, trainer, ride):
        _state, driver = ride
        driver.request_erg(200, _Errors())
        driver.shift_gear(1)  # with the request still on its way
        await trainer.wait_for(erg_bytes(200))
        await until(lambda: driver.snapshot().mode == "erg")
        driver.shift_gear(1)
        assert (driver.gear, driver.snapshot().erg_watts) == (12, 200)
        driver.follow_gradient()
        driver.shift_gear(1)
        assert driver.gear == 13

    async def test_refused_erg_shift_keeps_the_target_in_force(self, trainer, ride):
        _, driver = ride
        driver.request_erg(220, _Errors())
        await until(lambda: driver.snapshot().mode == "erg")
        trainer.answers[0x05] = 0x04
        errors = _Errors()
        driver.shift(1, errors)
        await until(lambda: errors)
        assert driver.snapshot().erg_watts == 220

    async def test_toggle_returns_to_the_latest_target(self, trainer, ride):
        _, driver = ride
        driver.toggle_mode(_Errors())
        await trainer.wait_for(erg_bytes(bridge_trainer.DEFAULT_ERG_W))
        driver.request_erg(230, _Errors())
        await until(lambda: driver.snapshot().erg_watts == 230)
        driver.toggle_mode(_Errors())
        assert driver.snapshot().mode == "sim"
        await trainer.wait_for(sim_bytes(0.0))
        driver.toggle_mode(_Errors())
        await trainer.wait_for(erg_bytes(230))


class TestPeculiarTrainers:
    """What must not make an ordinary trainer worse, or start a fight with an odd one."""

    async def test_dropouts_do_not_slow_down_an_ordinary_trainer(self, trainer, connect):
        control = TrainerControl()
        connect(control)
        for i in range(4):
            await until(lambda: control.ready)
            await control.apply(Simulation(1.0 + i))
            # The link was dead for a while before anybody noticed.
            control._written_at -= 1.5
            trainer.drop_connection()
            await until(lambda: not control.ready)
        assert control._pace_s == 0

    async def test_hanging_up_counts_only_in_a_row(self, monkeypatch):
        control = TrainerControl()
        now = asyncio.get_running_loop().time()
        for connected_at in (now, now - 100, now, now - 100, now):
            control._written_at = now
            control._note_drop(connected_at)
        assert control._pace_s == 0
        control._note_drop(now)
        assert control._pace_s > 0

    async def test_a_slow_pace_still_leaves_the_road_flat(self, trainer, connect, monkeypatch):
        monkeypatch.setattr(control_module, "CLOSE_TIMEOUT_S", 0.05)
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        await control.apply(Simulation(8.0))
        control._pace_s = 0.2
        await control._let_go(control._client)
        assert trainer.targets[-1] == sim_bytes(0)

    async def test_start_without_an_answer_does_not_cost_control(self, trainer, connect):
        trainer.answers[fc.OpCode.START_OR_RESUME] = SILENT
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        trainer.report(b"\x02\x01")
        await until(lambda: control._stopped)
        await control.apply(Simulation(3.0))
        assert control.ready
        assert trainer.requests.count(REQUEST_CONTROL) == 1

    async def test_the_limit_is_no_lower_than_what_it_has_taken(self, trainer, connect):
        trainer.steepest_pct = 7.9
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        for pct in (7.8, 8.4, 7.85, 12.0):
            await control.apply(Simulation(pct))
        # 8 is tried once, and nothing gentler than what was felt before.
        sent = [8.4, 8.0, 7.8]
        assert trainer.targets == [sim_bytes(p) for p in (7.8, *sent)]

    async def test_one_that_refuses_every_gradient_is_not_asked_for_ever(self, trainer, connect):
        trainer.answers[fc.OpCode.SET_SIMULATION_PARAMETERS] = 0x03
        control = TrainerControl()
        connect(control)
        await until(lambda: control.ready)
        for pct in (5.0, 5.5, 6.0, 6.5):
            with suppress(TrainerRefusedError):
                await control.apply(Simulation(pct))
        assert control.road == "none"
        assert len([r for r in trainer.targets if r[0] == 0x11]) < 10


class TestReports:
    """A trainer that tells its target now and then hasn't been changed by anybody."""

    @pytest.fixture
    async def held(self, trainer, connect, monkeypatch):
        """Holds a target; `later` lets the time pass in which a report is about it."""
        monkeypatch.setattr(control_module, "OVERRULE_S", 0)
        control = TrainerControl()
        control.alarms = 0

        def overruled() -> None:
            control.alarms += 1

        control.on_overruled = overruled
        connect(control)
        await until(lambda: control.ready)

        async def hold(target, echo=None):
            await control.apply(target)
            if echo is not None:
                trainer.report(echo)
                await asyncio.sleep(0.005)
            control._written_at -= control_module.ECHO_S

        control.hold = hold
        return control

    async def test_its_limit_is_not_somebody_else(self, trainer, held):
        # Takes 20 %, says 12 %, and goes on saying so.
        says = b"\x12\x00\x00" + (1200).to_bytes(2, "little") + b"\x28\x33"
        await held.hold(Simulation(20.0), echo=says)
        for _ in range(5):
            trainer.report(says)
        await asyncio.sleep(0.01)
        assert held.alarms == 0

    async def test_the_power_behind_a_gradient_is_not_somebody_else(self, trainer, held):
        await held.hold(Simulation(5.0), echo=b"\x08\xb4\x00")
        for watts in (181, 190, 230):
            trainer.report(b"\x08" + watts.to_bytes(2, "little"))
        await asyncio.sleep(0.01)
        assert held.alarms == 0

    async def test_a_change_is_overruled_but_not_for_ever(self, trainer, held):
        for _ in range(8):
            await held.hold(TargetPower(150), echo=b"\x08\x96\x00")
            trainer.report(b"\x08\xc8\x00")
            await asyncio.sleep(0.005)
        assert held.alarms == control_module.OVERRULE_LIMIT
        assert trainer.targets.count(erg_bytes(150)) == control_module.OVERRULE_LIMIT + 1
        # A new target is a new start.
        await held.hold(TargetPower(160), echo=b"\x08\xa0\x00")
        trainer.report(b"\x08\xc8\x00")
        await until(lambda: held.alarms == control_module.OVERRULE_LIMIT + 1)
