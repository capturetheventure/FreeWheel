"""The workouts a rider can choose from: those that ship with FreeWheel
(`workouts/standard.py`) and `.zwo` files in the rider's workouts folder, put
there by a client or by hand.

Built like `bridge.route_library`: ids are `own:<file name>`, or the plain id of
a standard workout, and are only looked up, never turned into a path. The
choice isn't kept here; it is for one ride.

No asyncio here. Callers run these methods in a thread, one at a time.
"""

from __future__ import annotations

import hashlib
import os
import re
from dataclasses import replace
from pathlib import Path

import structlog

from bridge.messages import WorkoutInfoData, WorkoutNoteData, WorkoutSegmentData
from bridge.own_files import file_name_for
from workouts import STANDARD_WORKOUTS, Workout, WorkoutError, load_workout, parse

log = structlog.get_logger(__name__)

MAX_FILE_BYTES = 1024 * 1024
MAX_OWN_WORKOUTS = 200


class WorkoutRequestError(Exception):
    """The request can't be met. The message is for the rider."""


class WorkoutLibrary:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        # By path: the file's time and size, and what we made of it (None if
        # it can't be ridden).
        self._known: dict[Path, tuple[tuple[int, int], Workout | None]] = {}

    def workouts(self) -> list[Workout]:
        """The standard ones, then the rider's own by name. Only reads files
        that are new or have changed."""
        paths = self._own_files()
        self._known = {path: known for path, known in self._known.items() if path in paths}
        own = [w for path in paths if (w := self._read(path)) is not None]
        return [*STANDARD_WORKOUTS, *sorted(own, key=lambda w: w.name.casefold())]

    def add(self, file_name: str, data: bytes) -> tuple[str, bool]:
        """Keep a `.zwo` file. Returns the workout's id, and whether it was
        there already. Raises `WorkoutRequestError`, or `OSError` if it can't be
        written."""
        if len(data) > MAX_FILE_BYTES:
            raise WorkoutRequestError("The file is over 1 MB, which no workout needs.")
        digest = hashlib.sha256(data).hexdigest()[:8]
        own = self._own_files()
        for path in own:
            if path.stem.endswith(f"-{digest}") and path.read_bytes() == data:
                return f"own:{path.stem}", True
        if len(own) >= MAX_OWN_WORKOUTS:
            raise WorkoutRequestError(
                f"There are {MAX_OWN_WORKOUTS} workouts already. Remove one you no longer ride."
            )
        try:
            parse(data, "new", "new")
        except WorkoutError as e:
            log.info("workout_refused", reason=str(e))
            raise WorkoutRequestError(str(e)) from e

        path = self.directory / file_name_for(file_name, digest, ".zwo", "workout")
        self.directory.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        try:
            temporary.write_bytes(data)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
        return f"own:{path.stem}", False

    def remove(self, workout_id: str) -> None:
        """Deletes one of the rider's own files. Raises `WorkoutRequestError` or
        `OSError`."""
        if any(w.id == workout_id for w in STANDARD_WORKOUTS):
            raise WorkoutRequestError("Only workouts you added yourself can be removed.")
        for path in self._own_files():
            if workout_id == f"own:{path.stem}":
                return path.unlink(missing_ok=True)
        raise WorkoutRequestError("This workout isn't there any more.")

    def _own_files(self) -> list[Path]:
        try:
            paths = sorted(self.directory.iterdir())
        except OSError:
            return []  # not there before the first workout is added
        return [p for p in paths if p.suffix.lower() == ".zwo" and not p.name.startswith(".")][
            :MAX_OWN_WORKOUTS
        ]

    def _read(self, path: Path) -> Workout | None:
        try:
            stat = path.stat()
        except OSError:
            return None
        version = (stat.st_mtime_ns, stat.st_size)
        known = self._known.get(path)
        if known is None or known[0] != version:
            workout = None
            try:
                if stat.st_size > MAX_FILE_BYTES:
                    raise WorkoutError(f"over {MAX_FILE_BYTES} bytes")
                workout = load_workout(path, f"own:{path.stem}")
                if workout.name == path.stem:
                    # The file doesn't say; undo what `file_name_for` did to its name.
                    plain = re.sub(r"-[0-9a-f]{8}$", "", path.stem).replace("-", " ").strip()
                    workout = replace(workout, name=plain or path.stem)
            except (WorkoutError, OSError) as e:
                log.warning("workout_not_listed", file=str(path), reason=str(e))
            known = (version, workout)
            self._known[path] = known
        return known[1]


def describe(workout: Workout) -> WorkoutInfoData:
    """As clients get it."""
    return WorkoutInfoData(
        id=workout.id,
        name=workout.name,
        description=workout.description,
        source="own" if workout.id.startswith("own:") else "standard",
        duration_s=workout.duration_s,
        segments=[
            WorkoutSegmentData(
                kind=s.kind,
                duration_s=s.duration_s,
                start=s.start,
                end=s.end,
                cadence_rpm=s.cadence_rpm,
                notes=[WorkoutNoteData(at_s=n.at_s, text=n.text) for n in s.notes],
                rep=s.rep,
                reps=s.reps,
            )
            for s in workout.segments
        ],
    )
