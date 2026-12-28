"""Workouts themselves: the model, the ones that ship, `.zwo` files, and the
library that keeps them."""

from __future__ import annotations

import pytest

from bridge.workout_library import MAX_FILE_BYTES, WorkoutLibrary, WorkoutRequestError, describe
from workouts import STANDARD_WORKOUTS, Note, Segment, Workout, WorkoutError, parse
from workouts.model import MAX_SEGMENTS, RAMP_STEP_S, free, intervals, ramp, steady


def zwo(parts: str, head: str = "<name>Evening Legs</name>") -> bytes:
    return f"<workout_file>{head}<workout>{parts}</workout></workout_file>".encode()


def read(parts: str, **kwargs) -> Workout:
    return parse(zwo(parts, **kwargs), "w", "from-the-file")


class TestSegments:
    def test_steady(self):
        segment = steady(60, 0.9)
        assert {segment.watts_at(t, 250) for t in (0, 30, 59.9)} == {225}

    def test_free_has_no_target(self):
        assert free(60).watts_at(10, 250) is None

    @pytest.mark.parametrize(("start", "end"), [(0.4, 0.8), (0.8, 0.4)])
    def test_ramp_goes_from_end_to_end_in_steps_a_trainer_can_follow(self, start, end):
        segment = ramp(600, start, end)
        targets = [segment.watts_at(t / 10, 250) for t in range(6000)]
        assert (targets[0], targets[-1]) == (start * 250, end * 250)
        assert targets == sorted(targets, reverse=start > end)
        assert len(set(targets)) == 21  # 100 W in steps of 5
        assert sum(targets) / len(targets) == pytest.approx(150, abs=1)

    def test_steep_ramp_leaves_time_for_each_step(self):
        segment = ramp(30, 0.5, 2.5)
        targets = [segment.watts_at(t / 10, 250) for t in range(300)]
        assert len(set(targets)) == 30 // RAMP_STEP_S
        assert (targets[0], targets[-1]) == (125, 625)

    def test_very_short_ramp_is_its_average(self):
        assert ramp(4, 0.5, 1.5).watts_at(0, 200) == 200

    def test_intervals_know_which_they_are(self):
        parts = intervals(3, (30, 1.2), (60, 0.5))
        assert [(p.rep, p.reps) for p in parts] == [(1, 3), (None, None)] * 1 + [
            (2, 3),
            (None, None),
            (3, 3),
            (None, None),
        ]

    @pytest.mark.parametrize("power", [-0.1, 90, float("nan"), None])
    def test_impossible_power(self, power):
        with pytest.raises(WorkoutError, match="times FTP"):
            Segment("steady", 60, power, power)


class TestStandardWorkouts:
    def test_ids_are_unique(self):
        assert len({w.id for w in STANDARD_WORKOUTS}) == len(STANDARD_WORKOUTS) >= 6

    @pytest.mark.parametrize("workout", STANDARD_WORKOUTS, ids=lambda w: w.id)
    def test_is_sensible(self, workout):
        assert 20 * 60 <= workout.duration_s <= 90 * 60
        assert workout.description
        assert workout.segments[0].start <= 0.5  # starts easily
        if workout.test is None:
            assert workout.segments[-1].end <= 0.5  # and ends that way
        assert describe(workout).duration_s == workout.duration_s


class TestZwo:
    def test_every_kind_of_part(self):
        workout = read(
            """
            <Warmup Duration="300" PowerLow="0.4" PowerHigh="0.7" Cadence="85"/>
            <SteadyState Duration="120.0" Power="0.88"/>
            <IntervalsT Repeat="2" OnDuration="30" OffDuration="45" OnPower="1.1"
                        OffPower="0.5" Cadence="100" CadenceResting="80"/>
            <Ramp Duration="60" PowerLow="0.9" PowerHigh="0.6"/>
            <FreeRide Duration="90" FlatRoad="1"/>
            <MaxEffort Duration="15"/>
            <Cooldown Duration="200" PowerLow="0.6" PowerHigh="0.3"/>
            """,
            head="<author>A</author><name> Evening\n Legs </name><description>Go.</description>"
            "<sportType>bike</sportType>",
        )
        assert (workout.name, workout.description) == ("Evening Legs", "Go.")
        assert workout.segments == (
            Segment("ramp", 300, 0.4, 0.7, 85),
            Segment("steady", 120, 0.88, 0.88),
            Segment("steady", 30, 1.1, 1.1, 100, rep=1, reps=2),
            Segment("steady", 45, 0.5, 0.5, 80),
            Segment("steady", 30, 1.1, 1.1, 100, rep=2, reps=2),
            Segment("steady", 45, 0.5, 0.5, 80),
            Segment("ramp", 60, 0.9, 0.6),
            Segment("free", 90),
            Segment("free", 15, notes=(Note(0, "As hard as you can"),)),
            Segment("ramp", 200, 0.6, 0.3),
        )

    def test_low_and_high_the_other_way_round(self):
        workout = read(
            '<Warmup Duration="60" PowerLow="0.7" PowerHigh="0.4"/>'
            '<Cooldown Duration="60" PowerLow="0.3" PowerHigh="0.6"/>'
        )
        assert [(s.start, s.end) for s in workout.segments] == [(0.4, 0.7), (0.6, 0.3)]

    def test_older_spelling(self):
        workout = read(
            '<steadystate duration="60" powerlow="0.8" powerhigh="0.9"/>'
            '<IntervalsT Repeat="1" OnDuration="9" OffDuration="9" PowerOnLow="1" PowerOnHigh="1.2"'
            ' PowerOffLow="0.4" PowerOffHigh="0.6"/>'
        )
        assert [s.start for s in workout.segments] == pytest.approx([0.85, 1.1, 0.5])

    def test_texts_go_to_the_part_they_fall_into(self):
        workout = read(
            """<SteadyState Duration="60" Power="0.5">
                 <textevent timeoffset="0" message="Hello"/>
                 <textevent timeoffset="40" message="Almost"/></SteadyState>
               <IntervalsT Repeat="2" OnDuration="10" OffDuration="10" OnPower="1" OffPower="0.5">
                 <textevent timeoffset="25" message="Again"/>
                 <textevent timeoffset="x" message="" /></IntervalsT>""".replace(
                'timeoffset="x"', 'timeoffset="1"'
            )
        )
        assert [s.notes for s in workout.segments] == [
            (Note(0, "Hello"), Note(40, "Almost")),
            (),
            (),
            (Note(5, "Again"),),
            (),
        ]

    def test_name_falls_back_to_the_file(self):
        assert read('<FreeRide Duration="60"/>', head="").name == "from-the-file"

    @pytest.mark.parametrize(
        "data",
        [
            b"",
            b"not xml",
            b"\x00\xff\xfe",
            b"<workout_file><workout>",
            b"<gpx/>",
            b"<workout_file><name>x</name></workout_file>",
            b'<?xml version="1.0" encoding="nonsense"?><workout_file/>',
            b'<!DOCTYPE a [<!ENTITY b "c">]><workout_file><workout/></workout_file>',
        ],
    )
    def test_not_a_workout_file(self, data):
        with pytest.raises(WorkoutError, match=r"isn't a \.zwo"):
            parse(data, "w", "w")

    @pytest.mark.parametrize(
        ("parts", "says"),
        [
            ("", "nothing to ride"),
            ('<SteadyState Power="0.8"/>', "no duration"),
            ('<SteadyState Duration="60"/>', "no power"),
            ('<SteadyState Duration="abc" Power="0.8"/>', "where a number belongs"),
            ('<SteadyState Duration="nan" Power="0.8"/>', "where a number belongs"),
            ('<SteadyState Duration="-5" Power="0.8"/>', "impossible length"),
            ('<SteadyState Duration="0" Power="0.8"/>', "impossible length"),
            ('<SteadyState Duration="1e300" Power="0.8"/>', "impossible length"),
            ('<SteadyState Duration="60" Power="180"/>', "times FTP"),
            ('<SteadyState Duration="60" Power="-1"/>', "times FTP"),
            ('<Juggling Duration="60"/>', "doesn't know: juggling"),
            (
                '<IntervalsT Repeat="1e300" OnDuration="1" OffDuration="1" OnPower="1" OffPower="1"/>',
                "can be repeated",
            ),
            (
                '<IntervalsT Repeat="0" OnDuration="1" OffDuration="1" OnPower="1" OffPower="1"/>',
                "can be repeated",
            ),
            ('<FreeRide Duration="1"/>' * (MAX_SEGMENTS + 1), "more than 500 parts"),
            ('<FreeRide Duration="40000"/>' * 2, "longer than 12 hours"),
        ],
    )
    def test_unusable_parts(self, parts, says):
        with pytest.raises(WorkoutError, match=says):
            read(parts)

    @pytest.mark.parametrize(
        "head", ["<sportType>run</sportType>", "<durationType>distance</durationType>"]
    )
    def test_not_for_cycling_by_time(self, head):
        with pytest.raises(WorkoutError, match="isn't for cycling"):
            read('<FreeRide Duration="60"/>', head=head)


class TestLibrary:
    FILE = zwo('<SteadyState Duration="60" Power="0.8"/>')

    @pytest.fixture
    def library(self, tmp_path) -> WorkoutLibrary:
        return WorkoutLibrary(tmp_path / "workouts")

    def test_add_list_remove(self, library):
        assert library.workouts() == list(STANDARD_WORKOUTS)
        workout_id, there = library.add("../../Évening legs!.ZWO", self.FILE)
        assert not there
        assert [p.parent for p in library.directory.iterdir()] == [library.directory]
        assert workout_id.startswith("own:evening-legs-")
        assert library.workouts()[-1].id == workout_id
        assert describe(library.workouts()[-1]).source == "own"
        assert library.add("other name.zwo", self.FILE) == (workout_id, True)
        library.remove(workout_id)
        assert library.workouts() == list(STANDARD_WORKOUTS)
        with pytest.raises(WorkoutRequestError, match="isn't there"):
            library.remove(workout_id)

    def test_bad_files_leave_nothing(self, library):
        for data in (b"nope", zwo(""), b" " * (MAX_FILE_BYTES + 1)):
            with pytest.raises(WorkoutRequestError):
                library.add("x.zwo", data)
        assert not library.directory.exists()

    def test_files_put_there_by_hand(self, library):
        library.directory.mkdir()
        (library.directory / "tuesday-hills.zwo").write_bytes(
            zwo('<FreeRide Duration="60"/>', head="")
        )
        (library.directory / "broken.zwo").write_bytes(b"nope")
        (library.directory / "notes.txt").write_bytes(b"nope")
        assert [w.name for w in library.workouts()[len(STANDARD_WORKOUTS) :]] == ["tuesday hills"]

    @pytest.mark.parametrize("workout_id", ["easy-spin", "own:../../secret", "own:x"])
    def test_only_own_ones_can_be_removed(self, library, tmp_path, workout_id):
        (tmp_path / "secret.zwo").write_bytes(self.FILE)
        with pytest.raises(WorkoutRequestError):
            library.remove(workout_id)
        assert (tmp_path / "secret.zwo").exists()
