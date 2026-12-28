"""The rides folder: what is in it, and what belongs to each ride.

A ride is up to seven files that share a name, its id:

    2026-12-27_18-30-00_tuesday-z2.fit            the ride (see `recording/`)
    2026-12-27_18-30-00_tuesday-z2.json           what a FIT file can't hold:
                                                  rider, label, route,
                                                  workout
    2026-12-27_18-30-00_tuesday-z2.highest.jpg    pictures, one per moment

The FIT file makes it a ride. Everything else is optional, so files recorded
by older versions, or copied here, are listed as well.

No asyncio here.
"""

from __future__ import annotations

import json
import os
import struct
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Literal, get_args

import structlog
from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

from bridge.messages import (
    MAX_RIDE_FILE_BYTES,
    MAX_SCREENSHOT_BYTES,
    RideData,
    RideScreenshotInfo,
    ScreenshotMoment,
    WorkoutResultData,
)
from bridge.profile_store import Profile
from bridge.session import RideOwner
from recording import NotARideError, SavedTotals, read_totals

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
    workout: WorkoutResultData | None = None

    @field_validator("workout", mode="wrap")
    @classmethod
    def _workout_if_understood(cls, value: Any, read: Any) -> WorkoutResultData | None:
        # The message inside is a strict one. See above.
        try:
            return read(value)
        except ValidationError:
            return None


class RideLibrary:
    def __init__(self, directory: Path) -> None:
        self.directory = directory
        # Reading a FIT file takes milliseconds, which adds up over a year.
        self._totals: dict[str, tuple[tuple[int, int], SavedTotals]] = {}
        self._current: str | None = None
        self._finished: tuple[str, float] | None = None

    # ---- the ride in progress --------------------------------------------

    def begin(
        self,
        ride_id: str,
        label: str | None,
        route_name: str | None,
        workout: WorkoutResultData | None = None,
        rider: RideOwner | None = None,
    ) -> None:
        """At the start rather than the end, so that a ride recovered after a
        crash still has its name."""
        self._current = ride_id
        try:
            details = _Details(
                label=label,
                profile_id=rider and rider.profile_id,
                rider_name=rider and rider.name,
                route_name=route_name,
                workout=workout,
            )
            self._write(ride_id, details)
        except OSError as e:
            log.warning("ride_details_not_saved", ride=ride_id, error=str(e))

    def finish(self, ride_id: str, *, keep: bool, workout: WorkoutResultData | None = None) -> None:
        self._current = None
        self._finished = (ride_id, time.monotonic()) if keep else None
        if keep:
            if workout is not None:
                try:
                    details = self._read(ride_id).model_copy(update={"workout": workout})
                    self._write(ride_id, details)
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
