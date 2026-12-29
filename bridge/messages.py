"""Pydantic models mirroring docs/MESSAGE_PROTOCOL.md.

This module is the single runtime source of truth for the WebSocket protocol.
Both the bridge server (when receiving from a client) and any tests/replay tools
parse incoming JSON through `parse_incoming` here.

Design notes:

* Every message subclass has a literal `type` field — Pydantic's discriminated
  union picks the right subclass on parse. Adding a new message means adding a
  new subclass and listing it in the union; nothing else.

* `Envelope` is generic over a payload model. We could have inlined `type/v/ts`
  on every payload, but factoring it out means new message types only have to
  define their `data` shape and a literal `type` discriminator.

* All numeric fields use float unless they're inherently discrete (HR bpm,
  RSSI dBm, ERG watts target). Pydantic will coerce ints → floats automatically
  on the wire.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    TypeAdapter,
    ValidationError,
)

from routes import Biome
from workouts.model import SegmentKind

# ---------------------------------------------------------------------------
# Shared base
# ---------------------------------------------------------------------------


class _StrictModel(BaseModel):
    """Base for every payload.

    Rejects unknown fields so silent typos in a client surface immediately
    rather than getting dropped.

    Rejects NaN / ±Infinity: the JSON parser accepts those literals, but they
    can't be serialized back out (they'd become `null`), so one bad
    `gradient_pct` from a client would turn a non-nullable field of every
    subsequent `telemetry.state` into `null`.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# ---------------------------------------------------------------------------
# Backend → Client payloads
# ---------------------------------------------------------------------------


class TelemetryStateData(_StrictModel):
    power_w: float
    cadence_rpm: float
    speed_mps: float
    hr_bpm: int | None = None
    distance_m: float
    gradient_pct: float
    route_position_m: float | None = None
    session_state: Literal["not_started", "riding", "paused"] | None = None
    session_elapsed_s: float | None = None
    auto_paused: bool = False
    ride_id: str | None = None
    profile_id: str | None = None
    timestamp_ms: int


class RoutePointData(_StrictModel):
    distance_m: float
    x_m: float
    y_m: float
    elevation_m: float


class RouteClimbData(_StrictModel):
    name: str
    start_m: float
    length_m: float  # on a loop it may reach into the next lap
    gain_m: float


class RouteLoadedData(_StrictModel):
    id: str
    name: str
    total_distance_m: float
    is_loop: bool
    biome: Biome | None = None
    points: list[RoutePointData]
    climbs: list[RouteClimbData] = Field(default_factory=list)


class WorkoutNoteData(_StrictModel):
    at_s: int
    text: str


class WorkoutSegmentData(_StrictModel):
    """Power is a fraction of FTP; None in a free segment."""

    kind: SegmentKind
    duration_s: int
    start: float | None = None
    end: float | None = None
    cadence_rpm: int | None = None
    notes: list[WorkoutNoteData] = Field(default_factory=list)
    rep: int | None = None
    reps: int | None = None


WorkoutSource = Literal["standard", "own"]


class WorkoutInfoData(_StrictModel):
    id: str
    name: str
    description: str | None = None
    source: WorkoutSource
    duration_s: int
    segments: list[WorkoutSegmentData]


class WorkoutsListData(_StrictModel):
    workouts: list[WorkoutInfoData]


class WorkoutsAddedData(_StrictModel):
    workout_id: str
    already_there: bool = False


class WorkoutStateData(_StrictModel):
    state: Literal["none", "chosen", "running", "finished", "left"] = "none"
    workout_id: str | None = None
    ftp_w: int | None = None
    intensity_pct: int = 100
    # The rest only while it is running.
    segment: int | None = None
    target_w: int | None = None
    segment_left_s: int | None = None
    workout_left_s: int | None = None
    next_target_w: int | None = None


class WorkoutPartData(_StrictModel):
    """What came of one segment, or as much of it as was ridden."""

    duration_s: float
    target_w: float | None = None  # None: a free one
    power_w: float


class WorkoutResultData(_StrictModel):
    """The workout of a ride. In a ride that a crash cut short, only its name."""

    name: str
    ftp_w: int
    intensity_pct: int = 100
    completed: bool = False
    skipped: int = 0  # segments left before their end
    held_pct: float | None = None
    parts: list[WorkoutPartData] = Field(default_factory=list)
    suggested_ftp_w: int | None = None


EffortKind = Literal["climb", "lap"]


class EffortData(_StrictModel):
    """One go at a climb or a lap, from its first metre to its last."""

    kind: EffortKind
    name: str
    lap: int  # from 1
    start_m: float
    length_m: float
    started_at_s: float
    time_s: float
    paused: bool = False
    counts: bool = True  # may be a record
    best_s: float | None = None  # the time to beat back then
    is_record: bool = False


class EffortUnderWayData(_StrictModel):
    kind: EffortKind
    climb: int | None = None  # which of `route.loaded`'s; None: the lap
    name: str
    lap: int
    started_at_s: float
    behind_s: int | None = None  # below 0: ahead
    paused: bool = False  # there was one in it: as a climb, it no longer counts


class EffortsStateData(_StrictModel):
    under_way: list[EffortUnderWayData] = Field(default_factory=list)
    finished: list[EffortData] = Field(default_factory=list)  # a moment ago
    climb_bests_s: list[float | None] = Field(default_factory=list)
    lap_best_s: float | None = None


class BestLapData(_StrictModel):
    route_id: str
    profile_id: str
    time_s: float


class RecordsListData(_StrictModel):
    laps: list[BestLapData]


class GhostRideData(_StrictModel):
    """An earlier ride on the route that can ride along."""

    ride_id: str
    profile_id: str
    started_at: str  # ISO 8601 with offset
    duration_s: float
    distance_m: float
    lap_s: float | None = None  # its first lap; None: didn't finish it, or it doesn't count
    best: bool = False


class GhostsListData(_StrictModel):
    route_id: str
    rides: list[GhostRideData]


class GhostTrackData(_StrictModel):
    """One value for every second of riding time, from 0 on."""

    ride_id: str
    started_at: str
    distance_m: list[float]
    cadence_rpm: list[int]
    power_w: list[int]


class GhostLoadedData(_StrictModel):
    for_ride: str  # the ride in progress
    ghost: GhostTrackData | None = None  # None: there was one, and it has been put away


class SessionSummaryData(_StrictModel):
    label: str | None = None
    profile_id: str | None = None
    rider_name: str | None = None
    duration_s: float
    distance_m: float
    avg_power_w: float
    max_power_w: float
    avg_hr_bpm: float | None = None
    avg_cadence_rpm: float | None = None
    energy_kj: float
    elevation_gain_m: float | None = None
    file_path: str | None = None
    save_error: str | None = None
    ride_id: str | None = None
    workout: WorkoutResultData | None = None
    efforts: list[EffortData] = Field(default_factory=list)


RouteSource = Literal["standard", "own", "given"]


class RouteInfoData(_StrictModel):
    """A route to choose from. The road itself comes with `route.loaded`."""

    id: str
    name: str
    description: str | None = None
    source: RouteSource
    total_distance_m: float
    is_loop: bool
    biome: Biome | None = None
    chosen_biome: Biome | None = None  # by the rider; None: automatic
    climbing_m: float
    steepest_pct: float
    profile: list[float]  # elevations at even distances


class RoutesListData(_StrictModel):
    routes: list[RouteInfoData]
    selected: str | None  # None: a free ride


class RoutesAddedData(_StrictModel):
    route_id: str
    already_there: bool = False


# What a picture of a ride shows. A ride has at most one of each, which is
# also what bounds their number.
ScreenshotMoment = Literal["start", "steepest", "highest", "top_speed", "finish"]


class RideScreenshotInfo(_StrictModel):
    moment: ScreenshotMoment
    file_path: str


class RideData(_StrictModel):
    """A saved ride. The figures are those of `SessionSummaryData`."""

    id: str
    started_at: str  # ISO 8601, in the bridge's time zone
    label: str | None = None
    profile_id: str | None = None
    rider_name: str | None = None  # as they were called then
    route_name: str | None = None
    workout: WorkoutResultData | None = None
    duration_s: float
    distance_m: float
    avg_power_w: float
    max_power_w: float
    avg_hr_bpm: float | None = None
    avg_cadence_rpm: float | None = None
    energy_kj: float
    elevation_gain_m: float | None = None
    file_path: str
    screenshots: list[RideScreenshotInfo] = Field(default_factory=list)
    efforts: list[EffortData] = Field(default_factory=list)


class RidesListData(_StrictModel):
    rides: list[RideData]
    has_more: bool = False
    before: str | None = None
    profile_id: str | None = None


class RideScreenshotData(_StrictModel):
    ride_id: str
    moment: ScreenshotMoment
    image: str  # base64 of a JPEG


# More than two days at one sample per second. A message that large would hold
# up everybody's telemetry for a noticeable moment.
MAX_RIDE_FILE_BYTES = 5 * 1024 * 1024


class RideFileData(_StrictModel):
    ride_id: str
    file_name: str
    content: str  # base64 of a FIT file


SensorKind = Literal["trainer", "power_meter", "heart_rate", "cadence", "speed", "unknown"]
DeviceRole = Literal["trainer", "power_meter", "heart_rate", "cadence", "speed"]
DeviceState = Literal["available", "connecting", "connected", "reconnecting", "failed"]


class DeviceErrorData(_StrictModel):
    reason: Literal[
        "bluetooth_off",
        "bluetooth_denied",
        "bluetooth_unavailable",
        "not_found",
        "unsupported",
        "connection_failed",
    ]
    message: str


class DiscoveredDevice(_StrictModel):
    id: str
    name: str
    kind: SensorKind
    rssi: int | None = None
    connected: bool = False
    services: list[str] = Field(default_factory=list)
    state: DeviceState = "available"
    error: DeviceErrorData | None = None
    roles: list[DeviceRole] = Field(default_factory=list)
    active_roles: list[DeviceRole] = Field(default_factory=list)
    measures: list[Literal["power", "cadence", "heart_rate"]] = Field(default_factory=list)
    quiet: bool = False
    note: str | None = None


class SensorDiscoveredData(_StrictModel):
    devices: list[DiscoveredDevice]
    scanning: bool = False
    remembered: bool = False


class TrainerStateData(_StrictModel):
    controllable: bool
    mode: Literal["sim", "erg"]
    erg_watts: int | None = None
    erg_applied_watts: int | None = None
    erg_min_watts: int | None = None
    erg_max_watts: int | None = None
    gear: int
    gear_count: int
    gear_ratio: float
    model: str | None = None
    firmware: str | None = None
    control: Literal["none", "asking", "granted", "blocked", "unsupported"] = "none"
    road: Literal["gradient", "level", "none"] | None = None
    holds_power: bool | None = None
    problem: str | None = None


class RemoteStateData(_StrictModel):
    state: Literal["off", "searching", "connected"]
    name: str | None = None


class AppProblemData(_StrictModel):
    reason: Literal["bluetooth_off", "bluetooth_denied", "bluetooth_unavailable"]
    message: str


class AppStateData(_StrictModel):
    version: str
    log_file: str | None = None
    problem: AppProblemData | None = None
    closing: bool = False


class AppQuitData(_StrictModel):
    end_ride: bool = False


class RemoteButtonData(_StrictModel):
    button: Literal[
        "up", "down", "left", "right", "select", "back", "menu", "steer_left", "steer_right"
    ]
    # False: let go. Only for the two that steer.
    pressed: bool = True


_JOINERS = "\u200c\u200d"


def _plain_name(name: str) -> str:
    # Some scripts need the joiners between their letters, though nobody sees them.
    name = " ".join("".join(c if c.isprintable() or c in _JOINERS else " " for c in name).split())
    if not name.strip(_JOINERS + " "):
        raise ValueError("a rider needs a name")
    return name


# The settings of a rider. To add one, add it to `ProfileSettings` with a
# default, and to `ProfilesChangeData` without; storage and messages follow.
RiderName = Annotated[str, StringConstraints(max_length=40), AfterValidator(_plain_name)]
RiderMass = Annotated[float, Field(ge=25, le=250)]
BikeMass = Annotated[float, Field(ge=3, le=40)]
RiderFtp = Annotated[int, Field(ge=50, le=600)]
RiderHeight = Annotated[int, Field(ge=140, le=210)]
# A name only clients understand.
RiderKit = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,40}$")]


# How much of a course's gradient the trainer simulates.
TrainerDifficulty = Annotated[int, Field(ge=0, le=100)]


# "off", "best" or the id of a ride, which only means something on its own road.
RiderGhost = Annotated[str, Field(min_length=1, max_length=200)]


class ProfileSettings(_StrictModel):
    name: RiderName
    rider_mass_kg: RiderMass = 75.0
    bike_mass_kg: BikeMass = 8.0
    ftp_w: RiderFtp = 200
    height_cm: RiderHeight = 180
    kit: RiderKit | None = None
    auto_pause: bool = True
    trainer_difficulty_pct: TrainerDifficulty = 100
    ghost: RiderGhost = "best"


class ProfileData(ProfileSettings):
    id: str


class ProfilesListData(_StrictModel):
    profiles: list[ProfileData]


class ProfilesAddedData(_StrictModel):
    profile_id: str


# ---------------------------------------------------------------------------
# Client → Backend payloads
# ---------------------------------------------------------------------------


class SetResistanceSimData(_StrictModel):
    mode: Literal["sim"]
    gradient_pct: float


class SetResistanceErgData(_StrictModel):
    mode: Literal["erg"]
    erg_watts: int = Field(ge=0, le=2000)


# Discriminated on `mode` so the union resolves cleanly. If we ever add a third
# resistance mode (e.g. "level" for older non-FTMS trainers), append it here.
SetResistanceData = Annotated[
    SetResistanceSimData | SetResistanceErgData,
    Field(discriminator="mode"),
]


class ShiftData(_StrictModel):
    steps: int = Field(ge=-30, le=30)


class ConnectDeviceData(_StrictModel):
    id: str
    role: DeviceRole


class DisconnectDeviceData(_StrictModel):
    id: str
    role: DeviceRole | None = None  # None: all of them


class StartScanData(_StrictModel):
    duration_s: float = Field(default=30.0, gt=0, le=120)


class StopScanData(_StrictModel):
    """Empty payload, see SessionPauseData."""


class SessionStartData(_StrictModel):
    rider_mass_kg: float = Field(gt=0, le=300)
    bike_mass_kg: float = Field(gt=0, le=50)
    label: str | None = None
    ftp_w: int | None = Field(default=None, ge=30, le=1000)
    profile_id: str | None = Field(default=None, max_length=40)


class SessionPauseData(_StrictModel):
    """Empty payload — modeled explicitly so the envelope shape is uniform."""


class SessionResumeData(_StrictModel):
    """Empty payload, like `SessionPauseData`."""


class SessionStopData(_StrictModel):
    save: bool = True


# A JPEG of 700 KiB in base64. The whole message has to stay below the 1 MiB
# that the WebSocket server accepts.
MAX_SCREENSHOT_BYTES = 700 * 1024
_MAX_IMAGE_CHARS = (MAX_SCREENSHOT_BYTES + 2) // 3 * 4


# A GPX file of 10 MiB in base64. Together with the rest of the message this is
# what the WebSocket server has to accept.
_MAX_GPX_CHARS = (10 * 1024 * 1024 + 2) // 3 * 4
MAX_MESSAGE_BYTES = _MAX_GPX_CHARS + 64 * 1024


class RoutesGetListData(_StrictModel):
    """Empty payload, like `SessionPauseData`."""


class RoutesSelectData(_StrictModel):
    # No default: forgetting the field shouldn't mean "a free ride".
    route_id: str | None = Field(max_length=300)


class RoutesAddData(_StrictModel):
    file_name: str = Field(max_length=300)
    content: str = Field(max_length=_MAX_GPX_CHARS)  # base64 of the file
    biome: Biome | None = None  # None: automatic


class RoutesSetBiomeData(_StrictModel):
    route_id: str = Field(max_length=300)
    # No default: forgetting the field shouldn't mean "automatic".
    biome: Biome | None


class RoutesRemoveData(_StrictModel):
    route_id: str = Field(max_length=300)


# A .zwo file of 1 MiB in base64.
_MAX_ZWO_CHARS = (1024 * 1024 + 2) // 3 * 4


class WorkoutsGetListData(_StrictModel):
    """Empty payload, like `SessionPauseData`."""


class WorkoutsSelectData(_StrictModel):
    workout_id: str | None = Field(max_length=300)  # no default, as for a route


class WorkoutsAddData(_StrictModel):
    file_name: str = Field(max_length=300)
    content: str = Field(max_length=_MAX_ZWO_CHARS)  # base64 of the file


class WorkoutsRemoveData(_StrictModel):
    workout_id: str = Field(max_length=300)


class WorkoutsSkipData(_StrictModel):
    # The one to leave, so that two presses at once don't skip two.
    segment: int = Field(ge=0)


class WorkoutsLeaveData(_StrictModel):
    """Empty payload, like `SessionPauseData`."""


class ProfilesGetListData(_StrictModel):
    """Empty payload, like `SessionPauseData`."""


class ProfilesAddData(ProfileSettings):
    """All but the name can be left out."""


class ProfilesChangeData(_StrictModel):
    """What is left out stays as it is."""

    profile_id: str = Field(max_length=40)
    name: RiderName | None = None
    rider_mass_kg: RiderMass | None = None
    bike_mass_kg: BikeMass | None = None
    ftp_w: RiderFtp | None = None
    height_cm: RiderHeight | None = None
    kit: RiderKit | None = None
    auto_pause: bool | None = None
    trainer_difficulty_pct: TrainerDifficulty | None = None
    ghost: RiderGhost | None = None


class ProfilesRemoveData(_StrictModel):
    profile_id: str = Field(max_length=40)


class RidesGetListData(_StrictModel):
    limit: int = Field(default=30, ge=1, le=100)
    before: str | None = Field(default=None, max_length=200)
    profile_id: str | None = Field(default=None, max_length=40)


class RidesGetScreenshotData(_StrictModel):
    ride_id: str = Field(max_length=200)
    moment: ScreenshotMoment


class RidesGetFileData(_StrictModel):
    ride_id: str = Field(max_length=200)


class RidesSetLabelData(_StrictModel):
    ride_id: str = Field(max_length=200)
    label: str | None = Field(max_length=200)


class RidesAddScreenshotData(_StrictModel):
    ride_id: str = Field(max_length=200)
    moment: ScreenshotMoment
    image: str = Field(max_length=_MAX_IMAGE_CHARS)


# ---------------------------------------------------------------------------
# Error (bidirectional)
# ---------------------------------------------------------------------------


ErrorCode = Literal["unknown_type", "validation", "internal", "not_ready"]


class ErrorData(_StrictModel):
    code: ErrorCode
    message: str
    ref_type: str | None = None


# ---------------------------------------------------------------------------
# Envelopes — one subclass per message type
# ---------------------------------------------------------------------------


class _Envelope(_StrictModel):
    # Every message type is at version 1 today. When one evolves, override `v`
    # on that subclass (e.g. `Literal[1, 2]`) — a version we don't know is a
    # validation error, not something to guess at.
    v: Literal[1] = 1
    ts: int  # monotonic milliseconds at send time


class TelemetryStateMsg(_Envelope):
    type: Literal["telemetry.state"]
    data: TelemetryStateData


class RouteLoadedMsg(_Envelope):
    type: Literal["route.loaded"]
    data: RouteLoadedData


class EffortsStateMsg(_Envelope):
    type: Literal["efforts.state"]
    data: EffortsStateData


class RecordsListMsg(_Envelope):
    type: Literal["records.list"]
    data: RecordsListData


class GhostsListMsg(_Envelope):
    type: Literal["ghosts.list"]
    data: GhostsListData


class GhostLoadedMsg(_Envelope):
    type: Literal["ghost.loaded"]
    data: GhostLoadedData


class SessionSummaryMsg(_Envelope):
    type: Literal["session.summary"]
    data: SessionSummaryData


class SensorDiscoveredMsg(_Envelope):
    type: Literal["sensor.discovered"]
    data: SensorDiscoveredData


class TrainerStateMsg(_Envelope):
    type: Literal["trainer.state"]
    data: TrainerStateData


class RemoteStateMsg(_Envelope):
    type: Literal["remote.state"]
    data: RemoteStateData


class RemoteButtonMsg(_Envelope):
    type: Literal["remote.button"]
    data: RemoteButtonData


class AppStateMsg(_Envelope):
    type: Literal["app.state"]
    data: AppStateData


class AppQuitMsg(_Envelope):
    type: Literal["app.quit"]
    data: AppQuitData = Field(default_factory=AppQuitData)


class SetResistanceMsg(_Envelope):
    type: Literal["control.set_resistance"]
    data: SetResistanceData


class ShiftMsg(_Envelope):
    type: Literal["control.shift"]
    data: ShiftData


class ConnectDeviceMsg(_Envelope):
    type: Literal["control.connect_device"]
    data: ConnectDeviceData


class DisconnectDeviceMsg(_Envelope):
    type: Literal["control.disconnect_device"]
    data: DisconnectDeviceData


class StartScanMsg(_Envelope):
    type: Literal["control.start_scan"]
    data: StartScanData


class StopScanMsg(_Envelope):
    type: Literal["control.stop_scan"]
    data: StopScanData


class SessionStartMsg(_Envelope):
    type: Literal["session.start"]
    data: SessionStartData


class SessionPauseMsg(_Envelope):
    type: Literal["session.pause"]
    data: SessionPauseData


class SessionResumeMsg(_Envelope):
    type: Literal["session.resume"]
    data: SessionResumeData


class SessionStopMsg(_Envelope):
    type: Literal["session.stop"]
    data: SessionStopData


class RoutesListMsg(_Envelope):
    type: Literal["routes.list"]
    data: RoutesListData


class RoutesAddedMsg(_Envelope):
    type: Literal["routes.added"]
    data: RoutesAddedData


class RoutesGetListMsg(_Envelope):
    type: Literal["routes.get_list"]
    data: RoutesGetListData


class RoutesSelectMsg(_Envelope):
    type: Literal["routes.select"]
    data: RoutesSelectData


class RoutesAddMsg(_Envelope):
    type: Literal["routes.add"]
    data: RoutesAddData


class RoutesRemoveMsg(_Envelope):
    type: Literal["routes.remove"]
    data: RoutesRemoveData


class RoutesSetBiomeMsg(_Envelope):
    type: Literal["routes.set_biome"]
    data: RoutesSetBiomeData


class WorkoutsListMsg(_Envelope):
    type: Literal["workouts.list"]
    data: WorkoutsListData


class WorkoutsAddedMsg(_Envelope):
    type: Literal["workouts.added"]
    data: WorkoutsAddedData


class WorkoutStateMsg(_Envelope):
    type: Literal["workout.state"]
    data: WorkoutStateData


class WorkoutsGetListMsg(_Envelope):
    type: Literal["workouts.get_list"]
    data: WorkoutsGetListData


class WorkoutsSelectMsg(_Envelope):
    type: Literal["workouts.select"]
    data: WorkoutsSelectData


class WorkoutsAddMsg(_Envelope):
    type: Literal["workouts.add"]
    data: WorkoutsAddData


class WorkoutsRemoveMsg(_Envelope):
    type: Literal["workouts.remove"]
    data: WorkoutsRemoveData


class WorkoutsSkipMsg(_Envelope):
    type: Literal["workouts.skip"]
    data: WorkoutsSkipData


class WorkoutsLeaveMsg(_Envelope):
    type: Literal["workouts.leave"]
    data: WorkoutsLeaveData


class ProfilesListMsg(_Envelope):
    type: Literal["profiles.list"]
    data: ProfilesListData


class ProfilesAddedMsg(_Envelope):
    type: Literal["profiles.added"]
    data: ProfilesAddedData


class ProfilesGetListMsg(_Envelope):
    type: Literal["profiles.get_list"]
    data: ProfilesGetListData


class ProfilesAddMsg(_Envelope):
    type: Literal["profiles.add"]
    data: ProfilesAddData


class ProfilesChangeMsg(_Envelope):
    type: Literal["profiles.change"]
    data: ProfilesChangeData


class ProfilesRemoveMsg(_Envelope):
    type: Literal["profiles.remove"]
    data: ProfilesRemoveData


class RidesListMsg(_Envelope):
    type: Literal["rides.list"]
    data: RidesListData


class RidesUpdatedMsg(_Envelope):
    type: Literal["rides.updated"]
    data: RideData


class RidesScreenshotMsg(_Envelope):
    type: Literal["rides.screenshot"]
    data: RideScreenshotData


class RidesFileMsg(_Envelope):
    type: Literal["rides.file"]
    data: RideFileData


class RidesGetListMsg(_Envelope):
    type: Literal["rides.get_list"]
    data: RidesGetListData


class RidesGetScreenshotMsg(_Envelope):
    type: Literal["rides.get_screenshot"]
    data: RidesGetScreenshotData


class RidesGetFileMsg(_Envelope):
    type: Literal["rides.get_file"]
    data: RidesGetFileData


class RidesSetLabelMsg(_Envelope):
    type: Literal["rides.set_label"]
    data: RidesSetLabelData


class RidesAddScreenshotMsg(_Envelope):
    type: Literal["rides.add_screenshot"]
    data: RidesAddScreenshotData


class ErrorMsg(_Envelope):
    type: Literal["error"]
    data: ErrorData


# ---------------------------------------------------------------------------
# Discriminated unions for parsing
# ---------------------------------------------------------------------------

# Messages the backend SENDS. Useful for typing producers.
OutgoingMessage = Annotated[
    TelemetryStateMsg
    | RouteLoadedMsg
    | RoutesListMsg
    | RoutesAddedMsg
    | WorkoutsListMsg
    | WorkoutsAddedMsg
    | WorkoutStateMsg
    | ProfilesListMsg
    | ProfilesAddedMsg
    | EffortsStateMsg
    | RecordsListMsg
    | GhostsListMsg
    | GhostLoadedMsg
    | SessionSummaryMsg
    | SensorDiscoveredMsg
    | TrainerStateMsg
    | RemoteStateMsg
    | RemoteButtonMsg
    | RidesListMsg
    | RidesUpdatedMsg
    | RidesScreenshotMsg
    | RidesFileMsg
    | ErrorMsg,
    Field(discriminator="type"),
]

# Messages the backend RECEIVES. This is what the WS server validates against.
IncomingMessage = Annotated[
    SetResistanceMsg
    | ShiftMsg
    | ConnectDeviceMsg
    | DisconnectDeviceMsg
    | StartScanMsg
    | StopScanMsg
    | SessionStartMsg
    | SessionPauseMsg
    | SessionResumeMsg
    | SessionStopMsg
    | RoutesGetListMsg
    | RoutesSelectMsg
    | RoutesAddMsg
    | RoutesRemoveMsg
    | RoutesSetBiomeMsg
    | WorkoutsGetListMsg
    | WorkoutsSelectMsg
    | WorkoutsAddMsg
    | WorkoutsRemoveMsg
    | WorkoutsSkipMsg
    | WorkoutsLeaveMsg
    | ProfilesGetListMsg
    | ProfilesAddMsg
    | ProfilesChangeMsg
    | ProfilesRemoveMsg
    | RidesGetListMsg
    | RidesGetScreenshotMsg
    | RidesGetFileMsg
    | RidesSetLabelMsg
    | RidesAddScreenshotMsg
    | AppQuitMsg
    | ErrorMsg,
    Field(discriminator="type"),
]

# Catch-all for tooling that needs to parse both directions (replay, tests).
AnyMessage = Annotated[
    TelemetryStateMsg
    | RouteLoadedMsg
    | RoutesListMsg
    | RoutesAddedMsg
    | WorkoutsListMsg
    | WorkoutsAddedMsg
    | WorkoutStateMsg
    | ProfilesListMsg
    | ProfilesAddedMsg
    | EffortsStateMsg
    | RecordsListMsg
    | GhostsListMsg
    | GhostLoadedMsg
    | SessionSummaryMsg
    | SensorDiscoveredMsg
    | TrainerStateMsg
    | RemoteStateMsg
    | RemoteButtonMsg
    | AppStateMsg
    | AppQuitMsg
    | SetResistanceMsg
    | ShiftMsg
    | ConnectDeviceMsg
    | DisconnectDeviceMsg
    | StartScanMsg
    | StopScanMsg
    | SessionStartMsg
    | SessionPauseMsg
    | SessionResumeMsg
    | SessionStopMsg
    | RoutesGetListMsg
    | RoutesSelectMsg
    | RoutesAddMsg
    | RoutesRemoveMsg
    | RoutesSetBiomeMsg
    | WorkoutsGetListMsg
    | WorkoutsSelectMsg
    | WorkoutsAddMsg
    | WorkoutsRemoveMsg
    | WorkoutsSkipMsg
    | WorkoutsLeaveMsg
    | ProfilesGetListMsg
    | ProfilesAddMsg
    | ProfilesChangeMsg
    | ProfilesRemoveMsg
    | RidesListMsg
    | RidesUpdatedMsg
    | RidesScreenshotMsg
    | RidesFileMsg
    | RidesGetListMsg
    | RidesGetScreenshotMsg
    | RidesGetFileMsg
    | RidesSetLabelMsg
    | RidesAddScreenshotMsg
    | ErrorMsg,
    Field(discriminator="type"),
]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Pydantic v2: TypeAdapter is how you parse a Union without wrapping it in a
# model. We build them once at import time so per-message parsing is cheap on
# the hot path.
#
# Errors about what a client sent go into the log and back to the client. They
# must not quote it: it can be a whole file, or something private.
_incoming_adapter: TypeAdapter[IncomingMessage] = TypeAdapter(
    IncomingMessage, config=ConfigDict(hide_input_in_errors=True)
)
_any_adapter: TypeAdapter[AnyMessage] = TypeAdapter(AnyMessage)


def parse_incoming(raw: str | bytes | dict) -> IncomingMessage:
    """Validate a client→backend message. Raises pydantic.ValidationError on bad input."""
    if isinstance(raw, str | bytes):
        return _incoming_adapter.validate_json(raw)
    return _incoming_adapter.validate_python(raw)


def parse_any(raw: str | bytes | dict) -> AnyMessage:
    """Validate a message in either direction. For tests and replay tools."""
    if isinstance(raw, str | bytes):
        return _any_adapter.validate_json(raw)
    return _any_adapter.validate_python(raw)


def unknown_type_of(error: ValidationError) -> str | None:
    """If `error` means "the envelope's `type` isn't one we know", return that
    type string; otherwise None.

    The protocol distinguishes `unknown_type` from `validation` errors so a
    newer client talking to an older backend can tell "this feature doesn't
    exist here" apart from "I built the message wrong".
    """
    for err in error.errors():
        # loc == () pins this to the top-level `type` discriminator — a bad
        # `data.mode` in set_resistance is also a union_tag_invalid, but nested.
        if err["type"] == "union_tag_invalid" and not err["loc"]:
            return str(err.get("ctx", {}).get("tag"))
    return None
