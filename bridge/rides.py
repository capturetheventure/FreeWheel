"""The rides folder: what is in it, and what belongs to each ride.

A ride is up to seven files that share a name, its id:

    2026-12-27_18-30-00_tuesday-z2.fit            the ride (see `recording/`)
    2026-12-27_18-30-00_tuesday-z2.json           what a FIT file can't hold:
                                                  rider, label, route,
                                                  workout, times of
                                                  climbs and laps
    2026-12-27_18-30-00_tuesday-z2.highest.jpg    pictures, one per moment

The FIT file makes it a ride. Everything else is optional, so files recorded
by older versions, or copied here, are listed as well.

No asyncio here.
"""

from __future__ import annotations

import json
import math
import os
import struct
import time
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, get_args

import structlog
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, field_validator

from bridge.ghosts import PastRide, first_lap
from bridge.messages import (
    MAX_RIDE_FILE_BYTES,
    MAX_SCREENSHOT_BYTES,
    EffortData,
    RideData,
    RideScreenshotInfo,
    ScreenshotMoment,
    WorkoutResultData,
)
from bridge.profile_store import Profile
from bridge.records import Effort, RiddenRoad
from bridge.session import RideOwner
from recording import NotARideError, SavedTotals, Track, read_totals, read_track
from routes import Route, same_road

log = structlog.get_logger(__name__)

# The picture of the finish is taken when the ride is over and has to be
# encoded and sent. Later than this, a finished ride takes no more pictures.
LATE_SCREENSHOT_S = 60.0
MAX_SCREENSHOT_SIDE = 4096


class RideRequestError(Exception):
    """The request can't be met. The message is for the rider."""


class _Details(BaseModel):
    # Lenient, unlike the protocol: a newer version may have added something,
    # and files from when FreeWheel uploaded rides to Strava have an `upload`.
    model_config = ConfigDict(extra="ignore")

    version: Literal[1] = 1
    label: str | None = None
    # Whose ride it is. The name stays when the profile is renamed or removed.
    profile_id: str | None = None
    rider_name: str | None = None
    route_name: str | None = None
    # Missing in rides from before 0.1.2, like all that follows but the workout. Those
    # rides have no efforts: nothing in them says whether a simulated rider rode them.
    route_id: str | None = None
    # `Route.fingerprint`: a route's id doesn't say whether the road is still the same.
    road: str | None = None
    simulated: bool = False
    workout: WorkoutResultData | None = None
    efforts: list[Effort] = Field(default_factory=list)

    @field_validator("workout", mode="wrap")
    @classmethod
    def _workout_if_understood(cls, value: Any, read: Any) -> WorkoutResultData | None:
        # The message inside is a strict one. See above.
        try:
            return read(value)
        except ValidationError:
            return None

    @field_validator("efforts", mode="before")
    @classmethod
    def _efforts_understood(cls, value: Any) -> list[Effort]:
        return [e for e in map(_effort, value) if e] if isinstance(value, list) else []


_EFFORT = TypeAdapter(Effort)


def _effort(value: Any) -> Effort | None:
    """None for one from a newer version, or one that makes no sense."""
    if isinstance(value, Effort):
        return value
    try:
        effort = _EFFORT.validate_python(value)
    except ValidationError:
        return None
    times = (effort.time_s, effort.length_m, effort.stopped_s, *effort.splits_s)
    sound = effort.splits_s and effort.time_s > 0 and effort.length_m > 0
    return effort if sound and all(map(math.isfinite, times)) else None


def effort_data(effort: Effort) -> EffortData:
    """For the clients, which do without the splits."""
    return EffortData(
        **{name: getattr(effort, name) for name in EffortData.model_fields if name != "counts"},
        counts=effort.counts,
    )


class RideLibrary:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        # Reading a FIT file takes milliseconds, which adds up over a year.
        self._totals: dict[str, tuple[tuple[int, int], SavedTotals]] = {}
        # The same for what records are made of.
        self._ridden: dict[str, tuple[tuple[int, int], bool, RiddenRoad | None]] = {}
        self._current: str | None = None
        # What is known about it. Its file may be out of reach for a moment, or never have
        # been written, and must not be replaced by one that has forgotten whose ride it is.
        self._begun = _Details()
        self._finished: tuple[str, float] | None = None

    # ---- the ride in progress --------------------------------------------

    def begin(
        self,
        ride_id: str,
        label: str | None,
        route: Route | None,
        workout: WorkoutResultData | None = None,
        rider: RideOwner | None = None,
        *,
        simulated: bool = False,
    ) -> None:
        """At the start rather than the end, so that a ride recovered after a
        crash still has its name."""
        self._current = ride_id
        self._begun = _Details(
            label=label,
            profile_id=rider and rider.profile_id,
            rider_name=rider and rider.name,
            route_name=route and route.name,
            route_id=route and route.id,
            road=route and route.fingerprint,
            simulated=simulated,
            workout=workout,
        )
        try:
            self._write(ride_id, self._begun)
        except OSError as e:
            log.warning("ride_details_not_saved", ride=ride_id, error=str(e))

    def keep_efforts(self, ride_id: str, efforts: list[Effort]) -> None:
        """All of the ride so far, which has to be the one in progress. Raises `OSError` if
        they can't be written."""
        rounded = [
            replace(
                effort,
                time_s=round(effort.time_s, 2),
                started_at_s=round(effort.started_at_s, 2),
                stopped_s=round(effort.stopped_s, 1),
                splits_s=tuple(round(s, 2) for s in effort.splits_s),
            )
            for effort in efforts
        ]
        self._begun = self._begun.model_copy(update={"efforts": rounded})
        self._write(ride_id, self._begun)

    def finish(self, ride_id: str, *, keep: bool, workout: WorkoutResultData | None = None) -> None:
        self._current = None
        self._finished = (ride_id, time.monotonic()) if keep else None
        if keep:
            if workout is not None:
                try:
                    self._write(ride_id, self._begun.model_copy(update={"workout": workout}))
                except OSError as e:
                    log.warning("ride_details_not_saved", ride=ride_id, error=str(e))
            return
        for path in (self._details_path(ride_id), *map(self._picture(ride_id), _MOMENTS)):
            try:
                path.unlink(missing_ok=True)
            except OSError as e:
                log.warning("ride_discard_failed", path=str(path), error=str(e))

    def add_screenshot(self, ride_id: str, moment: ScreenshotMoment, image: bytes) -> Path:
        """Keeps a picture; a newer one of the same moment replaces it. Raises
        `RideRequestError`, or `OSError` if it can't be written."""
        if ride_id != self._current and not self._just_finished(ride_id):
            raise RideRequestError("Pictures can only be added to the ride in progress.")
        check_jpeg(image)
        path = self._picture(ride_id)(moment)
        _replace(path, image)
        return path

    def _just_finished(self, ride_id: str) -> bool:
        if self._finished is None:
            return False
        finished, at = self._finished
        return finished == ride_id and time.monotonic() - at < LATE_SCREENSHOT_S

    # ---- saved rides -----------------------------------------------------

    def newest(
        self, limit: int, before: str | None = None, rider: Profile | None = None
    ) -> tuple[list[RideData], bool]:
        """The newest rides first, and whether there are more. With a `rider`,
        only theirs."""
        # Ids start with the date, so their order is the rides' order.
        ids = sorted((p.stem for p in self.directory.glob("*.fit")), reverse=True)
        rides: list[RideData] = []
        for ride_id in ids:
            if before is not None and ride_id >= before:
                continue
            if rider is not None:
                details = self._read(ride_id)
                if not rider.has_ridden(details.profile_id, details.label):
                    continue
            if len(rides) == limit:
                return rides, True
            try:
                rides.append(self.get(ride_id))
            except RideRequestError as e:
                log.info("ride_not_listed", ride=ride_id, reason=str(e))
        return rides, False

    def ridden_roads(self, *, simulated: bool) -> list[RiddenRoad]:
        """What records are made of: the rides of real riders, or those of simulated ones.
        Only reads what is new or has changed."""
        return [ride for ride in self._known_roads(simulated) if ride.efforts]

    def past_rides(
        self, road: str, *, simulated: bool, profile_id: str | None = None
    ) -> list[PastRide]:
        """All rides on this road, also those without a finished climb or lap. With a
        `profile_id`, only theirs. Slow the first time, if there are many."""
        found = []
        for ride in self._known_roads(simulated):
            if profile_id not in (None, ride.profile_id) or not same_road(ride.road, road):
                continue
            try:
                totals = self._read_totals(self.fit_path(ride.ride_id))
            except RideRequestError as e:
                log.info("ride_not_listed", ride=ride.ride_id, reason=str(e))
                continue
            found.append(
                PastRide(
                    ride_id=ride.ride_id,
                    profile_id=ride.profile_id,
                    road=ride.road,
                    started_at_s=totals.started_at_s,
                    duration_s=totals.duration_s,
                    distance_m=totals.distance_m,
                    lap_s=first_lap(ride.efforts),
                )
            )
        return found

    def read_track(self, ride_id: str) -> Track:
        """Second by second. Raises `RideRequestError`."""
        try:
            return read_track(self.read_fit(ride_id))
        except NotARideError as e:
            raise RideRequestError(f"The ride's file can't be read: {e}") from e

    def _known_roads(self, simulated: bool) -> list[RiddenRoad]:
        found: dict[str, tuple[tuple[int, int], bool, RiddenRoad | None]] = {}
        # A ride whose FIT file has been deleted is gone.
        for ride_id in [path.stem for path in self.directory.glob("*.fit")]:
            try:
                stat = self._details_path(ride_id).stat()
            except OSError:
                continue  # copied here, or from an old version
            version = (stat.st_mtime_ns, stat.st_size)
            known = self._ridden.get(ride_id)
            if known is None or known[0] != version:
                details, ridden = self._read(ride_id), None
                if details.profile_id and details.road:
                    ridden = RiddenRoad(
                        ride_id, details.profile_id, details.road, tuple(details.efforts)
                    )
                known = (version, details.simulated, ridden)
            found[ride_id] = known
        self._ridden = found
        return [ridden for _, was, ridden in found.values() if ridden and was == simulated]

    def get(self, ride_id: str) -> RideData:
        path = self.fit_path(ride_id)
        totals = self._read_totals(path)
        details = self._read(ride_id)
        pictures = [
            (picture, moment)
            for moment in _MOMENTS
            if (picture := self._picture(ride_id)(moment)).is_file()
        ]
        pictures.sort(key=lambda entry: entry[0].stat().st_mtime)
        return RideData(
            id=ride_id,
            started_at=datetime.fromtimestamp(totals.started_at_s).astimezone().isoformat(),
            label=details.label,
            profile_id=details.profile_id,
            rider_name=details.rider_name,
            route_name=details.route_name,
            workout=details.workout,
            duration_s=totals.duration_s,
            distance_m=totals.distance_m,
            avg_power_w=totals.avg_power_w,
            max_power_w=totals.max_power_w,
            avg_hr_bpm=totals.avg_hr_bpm,
            avg_cadence_rpm=totals.avg_cadence_rpm,
            energy_kj=totals.energy_kj,
            elevation_gain_m=totals.elevation_gain_m,
            file_path=str(path),
            screenshots=[
                RideScreenshotInfo(moment=moment, file_path=str(picture))
                for picture, moment in pictures
            ],
            efforts=[effort_data(effort) for effort in details.efforts],
        )

    def fit_path(self, ride_id: str) -> Path:
        path = self.directory / f"{ride_id}.fit"
        # The id comes from a client. It has to name a file in this folder, so
        # nothing that could lead out of it gets as far as the disk.
        if not _is_file_name(ride_id) or not path.is_file():
            raise RideRequestError("This ride isn't in the rides folder any more.")
        return path

    def set_label(self, ride_id: str, label: str | None) -> None:
        """What a saved ride is called. Its files keep their names, which others may
        know it by. Raises `RideRequestError`, or `OSError` if it can't be written."""
        self.fit_path(ride_id)
        label = (label or "").strip() or None
        path = self._details_path(ride_id)
        # Changed in place: what a newer version has put there, or whose ride it is,
        # must not get lost over a name.
        try:
            details = json.loads(path.read_bytes())
            if not isinstance(details, dict):
                raise ValueError("not an object")
        except FileNotFoundError:
            details = _Details().model_dump()
        except ValueError as e:
            log.warning("ride_details_unreadable", ride=ride_id, error=type(e).__name__)
            raise RideRequestError(
                f"What is known about this ride can't be read, so it keeps its name: {path}"
            ) from e
        details["label"] = label
        _replace(path, (json.dumps(details, indent=2, ensure_ascii=False) + "\n").encode())

    def read_fit(self, ride_id: str) -> bytes:
        path = self.fit_path(ride_id)
        try:
            with path.open("rb") as file:
                content = file.read(MAX_RIDE_FILE_BYTES + 1)
        except OSError as e:
            raise RideRequestError(f"The ride's file can't be read: {e.strerror}.") from e
        if len(content) > MAX_RIDE_FILE_BYTES:
            raise RideRequestError(
                f"The ride's file is over {MAX_RIDE_FILE_BYTES // 1024**2} MB, too large to "
                f"send. Copy it from the bridge's computer: {path}"
            )
        return content

    def read_screenshot(self, ride_id: str, moment: ScreenshotMoment) -> bytes:
        self.fit_path(ride_id)
        try:
            return self._picture(ride_id)(moment).read_bytes()
        except OSError as e:
            raise RideRequestError("This picture isn't in the rides folder any more.") from e

    # ---- files -----------------------------------------------------------

    def _details_path(self, ride_id: str) -> Path:
        return self.directory / f"{ride_id}.json"

    def _picture(self, ride_id: str):
        return lambda moment: self.directory / f"{ride_id}.{moment.replace('_', '-')}.jpg"

    def _read(self, ride_id: str) -> _Details:
        try:
            return _Details.model_validate_json(self._details_path(ride_id).read_bytes())
        except FileNotFoundError:
            return _Details()
        except (OSError, ValidationError) as e:
            log.warning("ride_details_unreadable", ride=ride_id, error=type(e).__name__)
            return _Details()

    def _write(self, ride_id: str, details: _Details) -> None:
        _replace(self._details_path(ride_id), (details.model_dump_json(indent=2) + "\n").encode())

    def _read_totals(self, path: Path) -> SavedTotals:
        try:
            stat = path.stat()
            version = (stat.st_mtime_ns, stat.st_size)
            known = self._totals.get(path.stem)
            if known is None or known[0] != version:
                known = (version, read_totals(path.read_bytes()))
                self._totals[path.stem] = known
            return known[1]
        except (OSError, NotARideError) as e:
            raise RideRequestError(f"The ride's file can't be read: {e}") from e


_MOMENTS: tuple[ScreenshotMoment, ...] = get_args(ScreenshotMoment)


def _is_file_name(name: str) -> bool:
    return not name.startswith(".") and not any(c in name for c in "/\\:\0")


def _replace(path: Path, content: bytes) -> None:
    """In one step, so that nobody ever sees half a file."""
    temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    try:
        temporary.write_bytes(content)
        temporary.replace(path)
    except OSError:
        temporary.unlink(missing_ok=True)
        raise


# ---------------------------------------------------------------------------
# Pictures from clients
# ---------------------------------------------------------------------------


def check_jpeg(data: bytes) -> None:
    """Raises `RideRequestError` unless this is one whole JPEG of a sensible
    size. Reads only the structure: whether the picture is any good is no
    concern of ours, but no other kind of file should end up on this disk."""
    if len(data) > MAX_SCREENSHOT_BYTES:
        raise RideRequestError(f"The picture is over {MAX_SCREENSHOT_BYTES // 1024} KiB.")
    try:
        width, height = _jpeg_size(data)
    except (IndexError, struct.error, ValueError) as e:
        raise RideRequestError("The picture isn't a valid JPEG.") from e
    if not (0 < width <= MAX_SCREENSHOT_SIDE and 0 < height <= MAX_SCREENSHOT_SIDE):
        raise RideRequestError(f"The picture is {width}x{height}; that is too large or empty.")


def _jpeg_size(data: bytes) -> tuple[int, int]:
    if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
        raise ValueError("no start or end marker")
    at = 2
    size = None
    while True:
        if data[at] != 0xFF:
            raise ValueError("no marker where one belongs")
        marker = data[at + 1]
        length = struct.unpack_from(">H", data, at + 2)[0]
        if marker == 0xDA:  # the image itself
            if size is None:
                raise ValueError("image before its size")
            return size
        # SOF0..SOF15, without the three other things in that range.
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack_from(">HH", data, at + 5)
            size = (width, height)
        at += 2 + length
