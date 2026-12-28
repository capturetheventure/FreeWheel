"""The ride's lifecycle: not started → riding ⇄ paused → not started.

`RideSession` is the only thing that starts, pauses or ends a ride. There is
one per bridge, shared by all clients, because there is one rider. Commands
are applied in the order they arrive, following two rules:

* Asking for what is already the case does nothing. Two clients that both
  press "pause" want the same thing. (That is also why there is no "toggle":
  the second one would undo the first.)
* A command that makes no sense in the current state is refused with a
  `SessionError` and changes nothing. In particular `start` never replaces a
  ride in progress, so no client can wipe out someone's ride by accident.

Before a start and after a stop, the world is live but nothing is recorded.
"Finished" is not a state the session stays in: finishing yields a
`FinishedRide` and the session is ready for the next start.

No asyncio here. Recording touches the disk, in small quick writes; see
`recording/recorder.py`.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal

import structlog

from bridge.state import FusedState
from recording import Recorder, RideSummary, Sample, summarize

log = structlog.get_logger(__name__)

SessionState = Literal["not_started", "riding", "paused"]


class SessionError(Exception):
    """The command isn't possible in the current state."""


@dataclass(frozen=True)
class RideOwner:
    profile_id: str
    name: str


@dataclass(frozen=True)
class FinishedRide:
    label: str | None
    summary: RideSummary
    path: Path | None  # None: discarded, or `save_error`
    save_error: str | None = None
    rider: RideOwner | None = None


class RideSession:
    def __init__(self, ride: FusedState, rides_dir: Path) -> None:
        self._ride = ride
        self._rides_dir = rides_dir
        self._recorder: Recorder | None = None  # None: not started
        self._label: str | None = None
        self._rider: RideOwner | None = None
        self._lap = 0
        # Paused because the rider stopped pedalling (`bridge.autopause`), not
        # because they asked for it.
        self._auto_paused = False

    @property
    def auto_paused(self) -> bool:
        return self.state == "paused" and self._auto_paused

    @property
    def state(self) -> SessionState:
        if self._recorder is None:
            return "not_started"
        return "paused" if self._ride.paused else "riding"

    @property
    def ride_id(self) -> str | None:
        """Names the ride in progress: its files are called this, with
        different endings. None if not started."""
        return None if self._recorder is None else self._recorder.journal.stem

    @property
    def profile_id(self) -> str | None:
        """Who is riding. None if not started, or if nobody said."""
        return None if self._recorder is None or self._rider is None else self._rider.profile_id

    @property
    def elapsed_s(self) -> float | None:
        """Riding time so far, without pauses. None if not started."""
        return None if self._recorder is None else self._ride.ride_time_s

    # ---- commands --------------------------------------------------------

    # `now` is monotonic seconds, as in FusedState; `wall_s` is Unix time.

    def start(
        self,
        rider_mass_kg: float,
        bike_mass_kg: float,
        label: str | None = None,
        rider: RideOwner | None = None,
        *,
        now: float | None = None,
        wall_s: float | None = None,
    ) -> None:
        """Raises `OSError` if the ride can't be recorded; it isn't started then."""
        if self._recorder is not None:
            raise SessionError("A ride is already in progress; stop it first.")
        wall_s = time.time() if wall_s is None else wall_s
        file_label = " ".join(filter(None, (rider and rider.name, label)))
        self._recorder = Recorder(self._rides_dir, datetime.fromtimestamp(wall_s), file_label)
        self._label = label
        self._rider = rider
        self._lap = 0
        self._ride.session_start(rider_mass_kg=rider_mass_kg, bike_mass_kg=bike_mass_kg)
        self._record(now, wall_s)

    def pause(
        self, *, auto: bool = False, now: float | None = None, wall_s: float | None = None
    ) -> None:
        """A rider who pauses a ride that has paused by itself means to keep it so."""
        self._require_ride()
        self._auto_paused = auto
        if not self._ride.paused:
            # Up to the last metre, so that the recording has no hole here.
            self._record(now, wall_s, closing=True)
            self._ride.paused = True

    def resume(self) -> None:
        self._require_ride()
        self._ride.paused = False

    def stop(
        self, save: bool = True, *, now: float | None = None, wall_s: float | None = None
    ) -> FinishedRide:
        recorder = self._require_ride()
        if not self._ride.paused:
            self._record(now, wall_s, closing=True)
        self._recorder = None
        self._ride.paused = False

        path, error = None, None
        if save:
            try:
                path = recorder.save()
            except Exception as e:
                log.exception("ride_save_failed", journal=str(recorder.journal))
                error = (
                    f"{e}. The recording is kept in {recorder.journal}; "
                    "the bridge tries again when it next starts."
                )
        else:
            try:
                recorder.discard()
            except OSError as e:
                log.warning("ride_discard_failed", error=str(e))
        return FinishedRide(self._label, summarize(recorder.samples), path, error, self._rider)

    # ---- recording -------------------------------------------------------

    def tick(self, *, now: float | None = None, wall_s: float | None = None) -> None:
        """Call after every `FusedState.advance`. Records once a second."""
        if self.state != "riding":
            return
        # Whole seconds of riding time, so that late ticks don't add up.
        if int(self._ride.ride_time_s) > int(self._recorder.samples[-1].elapsed_s):
            self._record(now, wall_s)

    def next_lap(self) -> None:
        """What is recorded from now on belongs to another part of the ride."""
        self._lap += 1

    def _record(self, now: float | None, wall_s: float | None, *, closing: bool = False) -> None:
        """A closing sample may replace the last one instead of adding one
        that is only a fraction of a second later."""
        timestamp = int(time.time() if wall_s is None else wall_s)
        samples = self._recorder.samples
        if samples:
            # The wall clock can be set back mid-ride; the recording can't.
            last = samples[-1].timestamp_s
            # The first one stays: durations are counted from it.
            may_replace = closing and len(samples) > 1
            timestamp = max(timestamp, last if may_replace else last + 1)
        ride = self._ride
        telemetry = ride.snapshot(0, now)
        elevation = lat = lon = None
        if ride.route is not None:
            position = ride.route.at(ride.distance_m)
            elevation = position.elevation_m
            lat, lon = ride.route.lat_lon(position)
        self._recorder.add(
            Sample(
                timestamp_s=timestamp,
                elapsed_s=ride.ride_time_s,
                power_w=telemetry["power_w"],
                cadence_rpm=telemetry["cadence_rpm"],
                speed_mps=telemetry["speed_mps"],
                distance_m=telemetry["distance_m"],
                hr_bpm=telemetry["hr_bpm"],
                elevation_m=elevation,
                lat_deg=lat,
                lon_deg=lon,
                lap=self._lap,
            )
        )

    def _require_ride(self) -> Recorder:
        if self._recorder is None:
            raise SessionError("No ride in progress.")
        return self._recorder
