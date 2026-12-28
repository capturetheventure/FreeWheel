"""Tests for `recording/`: the journal, saving, recovery, and the FIT files,
which are read back with `fitdecode`, an independent parser."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import fitdecode
import pytest

from recording import Recorder, Sample, fit, recover_rides, summarize
from recording import recorder as recorder_module

T0 = 1_800_000_000
STARTED = datetime(2026, 12, 27, 14, 5, 9)


def _sample(second: int, **changes) -> Sample:
    base = Sample(
        timestamp_s=T0 + second,
        elapsed_s=float(second),
        power_w=200.0 + second,
        cadence_rpm=90.0,
        speed_mps=9.5,
        distance_m=9.5 * second,
        hr_bpm=140,
        elevation_m=100.0 + second,
        lat_deg=47.25,
        lon_deg=-11.5,
    )
    return replace(base, **changes)


RIDE = [_sample(s) for s in range(11)]


def _read(data) -> dict[str, list[dict]]:
    """Every message by name, checksums verified."""
    messages: dict[str, list[dict]] = {}
    with fitdecode.FitReader(
        data,
        check_crc=fitdecode.CrcCheck.RAISE,
        error_handling=fitdecode.ErrorHandling.RAISE,
    ) as reader:
        for frame in reader:
            if isinstance(frame, fitdecode.FitDataMessage):
                values = {f.name: f.value for f in frame.fields}
                messages.setdefault(frame.name, []).append(values)
    return messages


class TestFit:
    def test_records(self):
        messages = _read(fit.encode(RIDE))
        assert len(messages["record"]) == len(RIDE)
        record = messages["record"][3]
        assert record["timestamp"] == datetime.fromtimestamp(T0 + 3, UTC)
        assert record["power"] == 203
        assert record["cadence"] == 90
        assert record["heart_rate"] == 140
        assert record["distance"] == pytest.approx(28.5)
        assert record["enhanced_speed"] == pytest.approx(9.5)
        assert record["enhanced_altitude"] == pytest.approx(103.0)
        degrees = 180 / 2**31
        assert record["position_lat"] * degrees == pytest.approx(47.25, abs=1e-6)
        assert record["position_long"] * degrees == pytest.approx(-11.5, abs=1e-6)

    def test_totals(self):
        messages = _read(fit.encode(RIDE))
        assert messages["file_id"][0]["type"] == "activity"
        for name in ("session", "lap"):
            total = messages[name][0]
            assert total["start_time"] == datetime.fromtimestamp(T0, UTC)
            assert total["sport"] == "cycling"
            assert total["sub_sport"] == "virtual_activity"
            assert total["total_elapsed_time"] == total["total_timer_time"] == 10
            assert total["total_distance"] == pytest.approx(95)
            assert total["avg_power"] == round(sum(range(201, 211)) / 10)
            assert total["max_power"] == 210
            assert (total["avg_heart_rate"], total["max_heart_rate"]) == (140, 140)
            assert total["avg_cadence"] == 90
            assert total["total_ascent"] == 10
            assert total["total_work"] == sum(range(201, 211))
            assert total["enhanced_avg_speed"] == pytest.approx(9.5)
        assert messages["activity"][0]["num_sessions"] == 1
        assert messages["activity"][0]["type"] == "manual"

    def test_laps(self):
        ride = [replace(s, lap=(i > 4) + (i > 9)) for i, s in enumerate(RIDE)]
        messages = _read(fit.encode(ride))
        laps = messages["lap"]
        assert messages["session"][0]["num_laps"] == len(laps) == 3
        assert [lap["message_index"] for lap in laps] == [0, 1, 2]
        assert [lap["total_timer_time"] for lap in laps] == [4, 5, 1]
        assert [lap["total_distance"] for lap in laps] == pytest.approx([38, 47.5, 9.5])
        assert [lap["avg_power"] for lap in laps] == [202, 207, 210]  # 202.5 is rounded to even
        assert [lap["start_time"] for lap in laps[1:]] == [lap["timestamp"] for lap in laps[:-1]]
        assert messages["session"][0]["total_distance"] == pytest.approx(95)
        assert len(messages["record"]) == len(RIDE)

    def test_no_lap_without_length(self):
        ride = [replace(s, lap=int(i > 0)) for i, s in enumerate(RIDE)]
        messages = _read(fit.encode(ride))
        assert [lap["total_timer_time"] for lap in messages["lap"]] == [10]
        assert messages["session"][0]["num_laps"] == 1

    def test_free_ride_without_heart_rate(self):
        ride = [replace(s, hr_bpm=None, elevation_m=None, lat_deg=None, lon_deg=None) for s in RIDE]
        messages = _read(fit.encode(ride))
        assert messages["session"][0]["sub_sport"] == "indoor_cycling"
        assert messages["session"][0]["avg_heart_rate"] is None
        assert messages["session"][0]["total_ascent"] is None
        record = messages["record"][0]
        for missing in ("heart_rate", "enhanced_altitude", "position_lat", "position_long"):
            assert record[missing] is None

    def test_pause_stops_the_timer(self):
        ride = [*RIDE[:6], *(replace(s, timestamp_s=s.timestamp_s + 60) for s in RIDE[6:])]
        messages = _read(fit.encode(ride))
        events = [(e["timestamp"].timestamp() - T0, e["event_type"]) for e in messages["event"]]
        assert events == [(0, "start"), (5, "stop_all"), (66, "start"), (70, "stop_all")]
        assert messages["session"][0]["total_elapsed_time"] == 70
        assert messages["session"][0]["total_timer_time"] == 10

    def test_absurd_values_do_not_break_the_file(self):
        crazy = _sample(1, power_w=1e6, cadence_rpm=-5.0, hr_bpm=999, elevation_m=-9e9)
        record = _read(fit.encode([RIDE[0], crazy]))["record"][1]
        assert record["power"] == 65534
        assert record["cadence"] == 0
        assert record["heart_rate"] == 254

    def test_single_sample(self):
        assert _read(fit.encode(RIDE[:1]))["session"][0]["total_timer_time"] == 0


class TestSummary:
    def test_coasting_counts_for_power_but_not_cadence(self):
        ride = [_sample(0), _sample(1, power_w=300.0), _sample(2, power_w=0.0, cadence_rpm=0.0)]
        total = summarize(ride)
        assert total.avg_power_w == pytest.approx(150)
        assert total.avg_cadence_rpm == 90
        assert total.energy_kj == pytest.approx(0.3)

    def test_uneven_samples_are_weighted_by_time(self):
        ride = [_sample(0), _sample(3, power_w=100.0), _sample(4, power_w=200.0)]
        assert summarize(ride).avg_power_w == pytest.approx(125)

    def test_only_climbing_counts_as_elevation_gain(self):
        ride = [_sample(i, elevation_m=e) for i, e in enumerate([10.0, 12.0, 5.0, 6.0])]
        assert summarize(ride).elevation_gain_m == pytest.approx(3)


class TestRecorder:
    def test_save(self, tmp_path):
        recorder = Recorder(tmp_path / "new" / "folder", STARTED, "Tuesday Z2")
        for sample in RIDE:
            recorder.add(sample)
        path = recorder.save()
        assert path.name == "2026-12-27_14-05-09_tuesday-z2.fit"
        assert list(path.parent.iterdir()) == [path]
        assert len(_read(path)["record"]) == len(RIDE)

    @pytest.mark.parametrize(
        ("label", "suffix"),
        [
            (None, ""),
            ("  ", ""),
            ("../../etc/passwd", "_etc-passwd"),
            ("Größe: 4+4 / hart!", "_größe-4-4-hart"),
            ("x" * 500, "_" + "x" * 50),
        ],
    )
    def test_label_in_the_file_name(self, tmp_path, label, suffix):
        recorder = Recorder(tmp_path, STARTED, label)
        assert recorder.journal.parent == tmp_path
        assert recorder.journal.name == f"2026-12-27_14-05-09{suffix}.journal"
        recorder.discard()

    def test_discard(self, tmp_path):
        recorder = Recorder(tmp_path, STARTED)
        recorder.add(RIDE[0])
        recorder.discard()
        assert list(tmp_path.iterdir()) == []

    def test_existing_rides_are_never_overwritten(self, tmp_path):
        names = []
        for _ in range(3):
            recorder = Recorder(tmp_path, STARTED)
            recorder.add(RIDE[0])
            names.append(recorder.save().stem)
        assert names == [f"2026-12-27_14-05-09{n}" for n in ("", "-2", "-3")]


class TestRecovery:
    def _crashed(self, directory, samples=RIDE) -> Recorder:
        """A journal whose process has died, which also released its lock."""
        recorder = Recorder(directory, STARTED, "crash")
        for sample in samples:
            recorder.add(sample)
        recorder._file.close()
        return recorder

    def test_every_sample_reaches_the_file_at_once(self, tmp_path):
        recorder = Recorder(tmp_path, STARTED)
        for count, sample in enumerate(RIDE, 1):
            recorder.add(sample)
            assert recorder.journal.read_bytes().count(b"\n") == count
        recorder.discard()

    def test_recovered_file_equals_a_saved_one(self, tmp_path):
        self._crashed(tmp_path)
        [path] = recover_rides(tmp_path)
        assert path.name == "2026-12-27_14-05-09_crash.fit"
        assert path.read_bytes() == fit.encode(RIDE)
        assert list(tmp_path.iterdir()) == [path]
        assert recover_rides(tmp_path) == []

    def test_the_journal_is_closed_before_it_is_deleted(self, tmp_path, monkeypatch):
        """Windows refuses to delete a file that is open, even by ourselves."""
        opened, deleted = [], []
        read, unlink = recorder_module._read_journal, Path.unlink

        def reads(file):
            opened.append(file)
            return read(file)

        def deletes(path, **options):
            deleted.append(all(file.closed for file in opened))
            unlink(path, **options)

        monkeypatch.setattr(recorder_module, "_read_journal", reads)
        monkeypatch.setattr(Path, "unlink", deletes)
        self._crashed(tmp_path)
        (tmp_path / "empty.journal").write_bytes(b"")
        recover_rides(tmp_path)
        assert deleted == [True, True]

    def test_line_cut_off_mid_write(self, tmp_path):
        journal = self._crashed(tmp_path).journal
        journal.write_bytes(journal.read_bytes()[:-30])
        [path] = recover_rides(tmp_path)
        assert len(_read(path)["record"]) == len(RIDE) - 1

    def test_crash_between_saving_and_deleting_the_journal(self, tmp_path):
        journal = self._crashed(tmp_path).journal
        journal.with_suffix(".fit").write_bytes(fit.encode(RIDE))
        assert len(recover_rides(tmp_path)) == 1
        assert len(list(tmp_path.iterdir())) == 1

    def test_crash_while_saving(self, tmp_path):
        journal = self._crashed(tmp_path).journal
        journal.with_suffix(".fit.partial").write_bytes(b"half a file")
        [path] = recover_rides(tmp_path)
        assert list(tmp_path.iterdir()) == [path]

    def test_unusable_journals(self, tmp_path):
        (tmp_path / "a.journal").write_bytes(b"")
        (tmp_path / "b.journal").write_bytes(b"\0" * 100)
        self._crashed(tmp_path)
        assert len(recover_rides(tmp_path)) == 1
        # The empty one is gone; the one with something in it isn't ours to judge.
        assert not (tmp_path / "a.journal").exists()
        assert (tmp_path / "b.journal").exists()

    def test_missing_directory(self, tmp_path):
        assert recover_rides(tmp_path / "nowhere") == []

    def test_ride_in_progress_elsewhere_is_left_alone(self, tmp_path):
        pytest.importorskip("fcntl")
        recorder = Recorder(tmp_path, STARTED)
        recorder.add(RIDE[0])
        assert recover_rides(tmp_path) == []
        recorder.add(RIDE[1])
        assert len(_read(recorder.save())["record"]) == 2

    def test_full_disk_for_a_while(self, tmp_path):
        class FlakyFile:
            """Fails three times, having written part of the data."""

            failures = 3

            def __init__(self, file) -> None:
                self.file = file

            def write(self, data: bytes) -> int:
                if len(self.file_bytes()) > 500 and self.failures:
                    self.failures -= 1
                    self.file.write(data[: len(data) * 2 // 3])
                    raise OSError("no space left")
                return self.file.write(data)

            def file_bytes(self) -> bytes:
                return recorder.journal.read_bytes()

            def close(self) -> None:
                self.file.close()

        recorder = Recorder(tmp_path, STARTED)
        recorder._file = FlakyFile(recorder._file)
        for sample in RIDE:
            recorder.add(sample)
        assert recorder.samples == RIDE
        assert recorder._file.failures == 0
        recorder._file.close()
        [path] = recover_rides(tmp_path)
        assert path.read_bytes() == fit.encode(RIDE)
