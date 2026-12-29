"""Tests for the rides folder: reading totals, listing, pictures, details."""

from __future__ import annotations

import json
import struct
from datetime import datetime

import pytest

from bridge import rides
from bridge.messages import MAX_SCREENSHOT_BYTES, WorkoutResultData
from bridge.rides import RideLibrary, RideRequestError, check_jpeg
from recording import NotARideError, Recorder, Sample, read_totals, summarize
from recording.fit import encode
from routes import DEMO_ROUTE_PATH, load_route


def jpeg(width: int = 640, height: int = 360, padding: int = 0) -> bytes:
    """The structure of a JPEG, without a picture in it."""

    def segment(marker: int, content: bytes) -> bytes:
        return struct.pack(">BBH", 0xFF, marker, len(content) + 2) + content

    return (
        b"\xff\xd8"
        + segment(0xE0, b"JFIF\0\1\1\0\0\1\0\1\0\0")
        + segment(0xC4, b"\0" * 20)
        + segment(0xC0, struct.pack(">BHHB", 8, height, width, 3) + b"\0" * 9)
        + segment(0xDA, b"\0" * 10)
        + b"\x12" * (padding + 10)
        + b"\xff\xd9"
    )


def samples(start: int = 1_766_000_000, seconds: int = 90, *, route: bool = True) -> list[Sample]:
    return [
        Sample(
            timestamp_s=start + i,
            elapsed_s=float(i),
            power_w=200 + i % 20,
            cadence_rpm=88,
            speed_mps=9,
            distance_m=9.0 * i,
            hr_bpm=140 if route else None,
            elevation_m=100 + i / 10 if route else None,
            lat_deg=30.0 if route else None,
            lon_deg=-40.0 if route else None,
        )
        for i in range(seconds)
    ]


def save_ride(directory, start: int, label: str | None = None) -> str:
    recorder = Recorder(directory, datetime.fromtimestamp(start), label)
    for s in samples(start):
        recorder.add(s)
    return recorder.save().stem


@pytest.fixture
def library(tmp_path) -> RideLibrary:
    return RideLibrary(tmp_path)


class TestReadTotals:
    @pytest.mark.parametrize("route", [True, False])
    def test_agrees_with_the_summary(self, route):
        ride = samples(route=route)
        expected, totals = summarize(ride), read_totals(encode(ride))
        assert totals.started_at_s == ride[0].timestamp_s
        assert totals.duration_s == pytest.approx(expected.duration_s)
        assert totals.distance_m == pytest.approx(expected.distance_m)
        assert totals.avg_power_w == pytest.approx(expected.avg_power_w, abs=0.5)
        assert totals.max_power_w == expected.max_power_w
        assert totals.avg_hr_bpm == expected.avg_hr_bpm
        assert totals.energy_kj == pytest.approx(expected.energy_kj, abs=0.01)
        if route:
            assert totals.elevation_gain_m == pytest.approx(expected.elevation_gain_m, abs=0.5)
        else:
            assert totals.elevation_gain_m is None

    def test_big_endian_and_developer_fields(self):
        # What other programs may write; ours uses neither.
        definition = (
            bytes((0x60, 0, 1)) + struct.pack(">H", 18) + bytes((2, 2, 4, 0x86, 8, 4, 0x86))
        )
        body = definition + bytes((1, 0, 3, 0)) + b"\x00" + struct.pack(">II", 1000, 5000) + b"abc"
        header = struct.pack("<BBHI4sH", 14, 0x20, 2100, len(body), b".FIT", 0)
        assert read_totals(header + body + b"\0\0").duration_s == 5.0

    @pytest.mark.parametrize("cut", [0, 5, 13, 60, 300])
    def test_damaged_file(self, cut):
        with pytest.raises(NotARideError):
            read_totals(encode(samples())[:cut])

    def test_something_else(self):
        with pytest.raises(NotARideError):
            read_totals(b"definitely not a FIT file, but long enough")


class TestLibrary:
    def test_newest_first_in_pages(self, library, tmp_path):
        ids = [save_ride(tmp_path, 1_766_000_000 + day * 86400) for day in range(5)]
        page, more = library.newest(2)
        assert ([r.id for r in page], more) == ([ids[4], ids[3]], True)
        page, more = library.newest(10, before=ids[3])
        assert ([r.id for r in page], more) == ([ids[2], ids[1], ids[0]], False)

    def test_empty_or_missing_folder(self, tmp_path):
        assert RideLibrary(tmp_path / "nowhere").newest(5) == ([], False)

    def test_files_that_are_no_rides_are_left_out(self, library, tmp_path):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        (tmp_path / "broken.fit").write_bytes(b"nonsense")
        (tmp_path / "notes.txt").write_text("hello")
        assert [r.id for r in library.newest(5)[0]] == [ride_id]

    def test_details_survive_until_the_ride_is_saved(self, library, tmp_path):
        recorder = Recorder(tmp_path, datetime.fromtimestamp(1_766_000_000), "Tuesday Z2!")
        library.begin(recorder.journal.stem, "Tuesday Z2!", load_route(DEMO_ROUTE_PATH))
        for s in samples():
            recorder.add(s)
        path = recorder.save()
        ride = RideLibrary(tmp_path).get(path.stem)
        assert (ride.label, ride.route_name) == ("Tuesday Z2!", "FreeWheel Demo Loop")
        assert datetime.fromisoformat(ride.started_at).timestamp() == 1_766_000_000

    def test_reads_the_file_unless_it_is_too_large(self, library, tmp_path, monkeypatch):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        path = tmp_path / f"{ride_id}.fit"
        size = len(path.read_bytes())
        monkeypatch.setattr(rides, "MAX_RIDE_FILE_BYTES", size)
        assert library.read_fit(ride_id) == path.read_bytes()
        monkeypatch.setattr(rides, "MAX_RIDE_FILE_BYTES", size - 1)
        with pytest.raises(RideRequestError, match="too large") as e:
            library.read_fit(ride_id)
        assert str(path) in str(e.value)

    def test_discarding_takes_everything_along(self, library, tmp_path):
        library.begin("a", None, None)
        library.add_screenshot("a", "top_speed", jpeg())
        assert len(list(tmp_path.iterdir())) == 2
        library.finish("a", keep=False)
        assert list(tmp_path.iterdir()) == []

    def test_details_from_when_rides_were_uploaded(self, library, tmp_path):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        details = tmp_path / f"{ride_id}.json"
        url = "https://www.strava.com/activities/7"
        upload = {"upload_id": "5", "activity_id": "7", "activity_url": url, "already_there": False}
        details.write_text(
            json.dumps({"version": 1, "label": "Old", "route_name": "Loop", "upload": upload})
        )
        before = details.read_bytes()
        ride = library.get(ride_id)
        assert (ride.label, ride.route_name) == ("Old", "Loop")
        assert "upload" not in ride.model_dump()
        assert [r.id for r in library.newest(5)[0]] == [ride_id]
        assert details.read_bytes() == before

    def test_workout_is_remembered(self, library, tmp_path):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        library.begin(ride_id, "Label", None, WorkoutResultData(name="Hills", ftp_w=200))
        assert library.get(ride_id).workout.name == "Hills"  # if the end is missed
        result = WorkoutResultData(name="Hills", ftp_w=200, completed=True, held_pct=88.0)
        library.finish(ride_id, keep=True, workout=result)
        ride = RideLibrary(tmp_path).get(ride_id)
        assert (ride.label, ride.workout) == ("Label", result)

        # From a newer version, say. The rest is still of use.
        details = tmp_path / f"{ride_id}.json"
        details.write_text(details.read_text().replace('"held_pct"', '"held"'))
        ride = library.get(ride_id)
        assert (ride.label, ride.workout) == ("Label", None)

    def test_unreadable_details_dont_hide_the_ride(self, library, tmp_path):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        (tmp_path / f"{ride_id}.json").write_text("{")
        assert library.get(ride_id).label is None

    @pytest.mark.parametrize(
        "bad", ["../secret", "/etc/passwd", "..", "", ".hidden", "a\\b", "a\0b"]
    )
    def test_ids_cant_leave_the_folder(self, library, tmp_path, bad):
        (tmp_path.parent / "secret.fit").write_bytes(encode(samples()))
        for ask in (library.get, library.read_fit, lambda i: library.read_screenshot(i, "start")):
            with pytest.raises(RideRequestError):
                ask(bad)


class TestScreenshots:
    def test_one_per_moment_next_to_the_ride(self, library, tmp_path):
        ride_id = save_ride(tmp_path, 1_766_000_000)
        library.begin(ride_id, None, None)
        library.add_screenshot(ride_id, "top_speed", jpeg())
        library.add_screenshot(ride_id, "top_speed", newer := jpeg(1280, 720))
        library.finish(ride_id, keep=True)
        library.add_screenshot(ride_id, "finish", jpeg())  # taken a moment too late
        assert [s.moment for s in library.get(ride_id).screenshots] == ["top_speed", "finish"]
        assert (tmp_path / f"{ride_id}.top-speed.jpg").read_bytes() == newer
        assert library.read_screenshot(ride_id, "top_speed") == newer

    def test_other_rides_are_left_alone(self, library, tmp_path, monkeypatch):
        old = save_ride(tmp_path, 1_766_000_000)
        with pytest.raises(RideRequestError):
            library.add_screenshot(old, "start", jpeg())
        library.begin(old, None, None)
        library.finish(old, keep=True)
        monkeypatch.setattr(rides, "LATE_SCREENSHOT_S", 0)
        with pytest.raises(RideRequestError):
            library.add_screenshot(old, "finish", jpeg())

    @pytest.mark.parametrize(
        "data",
        [
            b"",
            b"\x89PNG\r\n\x1a\n" + b"\0" * 100,
            b"\xff\xd8\xff\xd9",
            b"\xff\xd8<script>alert(1)</script>\xff\xd9",
            jpeg()[:-2],  # cut off
            jpeg() + b"#!/bin/sh",
            jpeg(0, 100),
            jpeg(9000, 100),
            jpeg(padding=MAX_SCREENSHOT_BYTES),
        ],
        ids=["empty", "png", "hollow", "html", "cut", "appended", "zero", "wide", "big"],
    )
    def test_only_whole_jpegs_of_a_sensible_size(self, data):
        with pytest.raises(RideRequestError):
            check_jpeg(data)

    def test_largest_picture_fits_into_a_message(self):
        check_jpeg(jpeg(4096, 4096, padding=MAX_SCREENSHOT_BYTES - 200))
        assert MAX_SCREENSHOT_BYTES * 4 / 3 + 1000 < 2**20


class TestSetLabel:
    def test_changes_nothing_else_not_even_what_this_version_does_not_know(self, library):
        (library.directory / "a.fit").write_bytes(encode(samples()))
        details = library.directory / "a.json"
        known = {"version": 2, "profile_id": "p1", "workout": {"new": 1}, "more": [1]}
        details.write_text(json.dumps(known))
        library.set_label("a", " Köln ")
        assert json.loads(details.read_text("utf-8")) == known | {"label": "Köln"}

    @pytest.mark.parametrize("content", ['{"version": 1, "prof', "[]", "\x00"])
    def test_leaves_what_it_cannot_read_as_it_is(self, library, content):
        (library.directory / "a.fit").write_bytes(encode(samples()))
        details = library.directory / "a.json"
        details.write_text(content)
        with pytest.raises(RideRequestError, match="keeps its name"):
            library.set_label("a", "Köln")
        assert details.read_text() == content

    def test_of_a_file_copied_here(self, library):
        (library.directory / "a.fit").write_bytes(encode(samples()))
        library.set_label("a", "Köln")
        assert library.get("a").label == "Köln"
