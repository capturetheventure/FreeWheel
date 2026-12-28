"""Tests for `bridge.session`: every transition, and what gets recorded."""

from __future__ import annotations

import pytest

from bridge.messages import TelemetryStateData
from bridge.session import RideSession, SessionError, SessionState
from bridge.state import FusedState
from recording import recover_rides
from routes import DEMO_ROUTE_PATH, load_route

WALL = 1_800_000_000.25  # Unix time at monotonic 0


class Bridge:
    """The bridge's loop with a hand-cranked clock, at a steady 200 W."""

    def __init__(self, rides_dir, route=None) -> None:
        self.ride = FusedState(route=route)
        self.session = RideSession(self.ride, rides_dir)
        self.now = 0.0
        self.wall_offset = WALL

    @property
    def clock(self) -> dict:
        return {"now": self.now, "wall_s": self.now + self.wall_offset}

    def run(self, seconds: float) -> None:
        end = self.now + seconds
        while self.now < end - 1e-9:
            self.now += 0.05
            self.ride.ingest({"service": "power", "instantaneous_power_w": 200}, now=self.now)
            self.ride.ingest({"service": "hr", "bpm": 140}, now=self.now)
            self.ride.advance(self.now)
            self.session.tick(**self.clock)

    def start(self, label=None) -> None:
        self.session.start(78.0, 8.5, label, **self.clock)

    def pause(self) -> None:
        self.session.pause(**self.clock)

    def stop(self, save=True):
        return self.session.stop(save, **self.clock)

    @property
    def samples(self):
        return self.session._recorder.samples


@pytest.fixture
def bridge(tmp_path):
    b = Bridge(tmp_path)
    b.run(5)
    return b


class TestTransitions:
    def test_world_is_live_but_unrecorded_before_a_start(self, bridge, tmp_path):
        assert bridge.session.state == "not_started"
        assert bridge.session.elapsed_s is None
        assert bridge.ride.distance_m > 0
        assert list(tmp_path.iterdir()) == []

    def test_whole_life(self, bridge, tmp_path):
        bridge.start("Evening")
        assert bridge.session.state == "riding"
        assert (bridge.session.elapsed_s, bridge.ride.distance_m) == (0.0, 0.0)
        assert bridge.ride.ride_params.rider_mass_kg == 78.0
        bridge.run(10)
        bridge.pause()
        assert bridge.session.state == "paused"
        distance = bridge.ride.distance_m
        bridge.run(60)
        assert bridge.ride.distance_m == distance
        assert bridge.session.elapsed_s == pytest.approx(10)
        bridge.session.resume()
        assert bridge.session.state == "riding"
        bridge.run(10)
        finished = bridge.stop()

        assert bridge.session.state == "not_started"
        assert bridge.session.elapsed_s is None
        assert finished.label == "Evening"
        assert finished.summary.duration_s == pytest.approx(20)
        assert finished.summary.distance_m == bridge.ride.distance_m
        assert finished.summary.avg_power_w == pytest.approx(200)
        assert finished.summary.energy_kj == pytest.approx(4.0)
        assert finished.summary.avg_hr_bpm == pytest.approx(140)
        assert finished.summary.elevation_gain_m is None
        assert finished.path == next(tmp_path.iterdir())

    @pytest.mark.parametrize("command", ["pause", "resume", "stop"])
    def test_without_a_ride_these_are_refused(self, bridge, command):
        before = bridge.ride.distance_m
        with pytest.raises(SessionError, match="No ride"):
            getattr(bridge.session, command)()
        assert bridge.session.state == "not_started"
        assert bridge.ride.distance_m == before
        bridge.run(1)
        assert bridge.ride.distance_m > before  # not paused by accident

    @pytest.mark.parametrize("paused", [False, True])
    def test_start_never_replaces_a_ride(self, bridge, paused):
        bridge.start("First")
        bridge.run(5)
        if paused:
            bridge.pause()
        state, distance = bridge.session.state, bridge.ride.distance_m
        with pytest.raises(SessionError, match="already"):
            bridge.session.start(50.0, 5.0, "Second")
        assert (bridge.session.state, bridge.ride.distance_m) == (state, distance)
        assert bridge.ride.ride_params.rider_mass_kg == 78.0
        assert bridge.stop().label == "First"

    def test_pause_and_resume_can_be_repeated(self, bridge):
        bridge.start()
        bridge.session.resume()
        assert bridge.session.state == "riding"
        bridge.run(3)
        bridge.pause()
        bridge.run(3)
        recorded = list(bridge.samples)
        bridge.pause()
        assert bridge.session.state == "paused"
        assert bridge.samples == recorded

    def test_stop_while_paused_then_the_world_moves_again(self, bridge):
        bridge.start()
        bridge.run(5)
        bridge.pause()
        bridge.run(5)
        finished = bridge.stop()
        assert finished.summary.duration_s == pytest.approx(5)
        distance = bridge.ride.distance_m
        bridge.run(1)
        assert bridge.ride.distance_m > distance

    def test_second_stop_is_refused_and_a_new_ride_is_possible(self, bridge, tmp_path):
        bridge.start()
        bridge.stop()
        with pytest.raises(SessionError):
            bridge.stop()
        bridge.start()  # within the same second: must not overwrite the first
        bridge.stop()
        assert len(list(tmp_path.glob("*.fit"))) == 2

    def test_discard(self, bridge, tmp_path):
        bridge.start()
        bridge.run(5)
        finished = bridge.stop(save=False)
        assert finished.path is None
        assert finished.save_error is None
        assert finished.summary.duration_s == pytest.approx(5)
        assert list(tmp_path.iterdir()) == []

    def test_failed_start_changes_nothing(self, tmp_path):
        blocked = tmp_path / "file"
        blocked.write_text("")
        bridge = Bridge(blocked)
        bridge.run(5)
        distance = bridge.ride.distance_m
        with pytest.raises(OSError):
            bridge.start()
        assert bridge.session.state == "not_started"
        assert bridge.ride.distance_m == distance

    def test_failed_save_is_reported_and_recoverable(self, bridge, tmp_path, monkeypatch):
        def broken(_samples):
            raise OSError("disk on fire")

        bridge.start()
        bridge.run(5)
        with monkeypatch.context() as m:
            m.setattr("recording.fit.encode", broken)
            finished = bridge.stop()
        assert finished.path is None
        assert "disk on fire" in finished.save_error
        assert bridge.session.state == "not_started"
        assert len(recover_rides(tmp_path)) == 1


class TestSampling:
    def test_once_a_second_of_riding(self, bridge):
        bridge.start()
        bridge.run(60)
        samples = bridge.samples
        assert len(samples) == pytest.approx(61, abs=1)
        assert [int(s.elapsed_s + 1e-6) for s in samples[:4]] == [0, 1, 2, 3]
        assert samples[0].timestamp_s == int(WALL + 5)
        assert samples[0].distance_m == 0
        assert (samples[-1].power_w, samples[-1].hr_bpm) == (200.0, 140)

    def test_ride_within_one_second_of_the_clock(self, bridge):
        bridge.start()
        bridge.run(0.3)
        assert int(bridge.clock["wall_s"]) == bridge.samples[0].timestamp_s
        summary = bridge.stop().summary
        assert summary.duration_s == pytest.approx(0.3)
        assert summary.avg_power_w == pytest.approx(200)

    def test_nothing_while_paused_and_no_hole_before_it(self, bridge):
        bridge.start()
        bridge.run(5.5)
        bridge.pause()
        assert bridge.samples[-1].distance_m == bridge.ride.distance_m
        count = len(bridge.samples)
        bridge.run(30)
        assert len(bridge.samples) == count
        bridge.session.resume()
        bridge.run(2)
        after = bridge.samples[count]
        assert after.timestamp_s - bridge.samples[count - 1].timestamp_s >= 30

    def test_timestamps_increase_when_the_clock_is_set_back(self, bridge):
        bridge.start()
        bridge.run(5)
        bridge.wall_offset -= 3600
        bridge.run(5)
        stamps = [s.timestamp_s for s in bridge.samples]
        assert stamps == sorted(set(stamps))
        assert stamps[-1] - stamps[0] == pytest.approx(10, abs=2)

    def test_position_and_elevation_on_a_route(self, tmp_path):
        route = load_route(DEMO_ROUTE_PATH)
        bridge = Bridge(tmp_path, route)
        bridge.start()
        bridge.ride.distance_m = 1500.0
        bridge.run(30)
        sample = bridge.samples[-1]
        here = route.at(sample.distance_m)
        assert sample.elevation_m == here.elevation_m
        assert (sample.lat_deg, sample.lon_deg) == route.lat_lon(here)
        assert bridge.stop().summary.elevation_gain_m > 1


def test_states_are_the_ones_in_the_protocol():
    wire = TelemetryStateData.model_fields["session_state"].annotation
    assert wire == SessionState | None
