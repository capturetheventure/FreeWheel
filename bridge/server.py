"""WebSocket bridge — sensor ingestion, fusion, fan-out.

Runs on `127.0.0.1:8765` by default and speaks the JSON protocol defined in
`docs/MESSAGE_PROTOCOL.md`. Five concurrent jobs:

    1. The device manager (`bridge.devices`): one asyncio task per connected
       BLE device, each with its own auto-reconnect loop, and scanning while a
       client asks for it. Readings flow into `FusedState.ingest`. With
       `--simulate`, `sensors.sim.SimulatedRadio` takes the place of Bluetooth;
       everything else is the same.
    2. A 20 Hz broadcast task that advances and records the ride, builds a
       `telemetry.state` envelope from the fused state and pushes it to every
       connected WebSocket client.
    3. The WebSocket server itself, which accepts client connections (from
       this machine's own pages only — see `LOOPBACK_ORIGIN`) and dispatches
       inbound `control.*` messages to the state and `session.*` messages to
       the `RideSession` (`bridge.session`).
    4. The trainer driver (`bridge.trainer`), which passes the current
       gradient or ERG target on to the trainer during a ride, and keeps it
       flat otherwise.
    5. The remote (`bridge.remote`): button presses from BikeControl. What the
       bridge can do itself, it does; the rest goes to the clients.

The same broadcast task takes the ride through a workout, if one is chosen
(`bridge.workouts_desk`, `workouts.*`), and times its climbs and laps
(`bridge.records_desk`, `efforts.state` and `records.list`).

Past rides and their pictures (`rides.*`) are the business of
`bridge.rides_desk`. Choosing, adding and removing routes (`routes.*`) is that
of `bridge.routes_desk`, and who rides here (`profiles.*`) that of
`bridge.profiles_desk`.

Speed and distance are simulated: `FusedState.advance` feeds the fused power
and the current gradient to `physics`. The ride goes on whether or not a
client is connected. On shutdown, a ride in progress is saved.
"""

from __future__ import annotations

import asyncio
import errno
import logging
import os
import re
import signal
import socket
import sys
import time
from collections.abc import Awaitable, Callable, Coroutine, Sequence
from contextlib import suppress
from dataclasses import replace
from http import HTTPStatus
from ipaddress import ip_address
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal
from urllib.parse import urlsplit

import click
import structlog
from pydantic import ValidationError
from websockets.asyncio.server import ServerConnection, broadcast, serve
from websockets.exceptions import ConnectionClosed
from websockets.http11 import Request, Response

from bridge.app_desk import App, AppDesk
from bridge.autopause import STOPPED_RPM, STOPPED_W, AutoPause
from bridge.awake import Hold, KeepAwake, hold_for_this_system
from bridge.devices import DeviceManager, DeviceRequestError
from bridge.ghost_desk import GhostDesk
from bridge.logind import end_of_session
from bridge.messages import (
    MAX_MESSAGE_BYTES,
    AppQuitMsg,
    ConnectDeviceMsg,
    DisconnectDeviceMsg,
    EffortData,
    EffortsStateData,
    ErrorCode,
    ErrorData,
    ErrorMsg,
    RemoteButtonData,
    RemoteButtonMsg,
    RemoteStateData,
    RemoteStateMsg,
    RouteClimbData,
    RouteLoadedData,
    RouteLoadedMsg,
    RoutePointData,
    SensorDiscoveredMsg,
    SessionPauseMsg,
    SessionResumeMsg,
    SessionStartMsg,
    SessionStopMsg,
    SessionSummaryData,
    SessionSummaryMsg,
    SetResistanceMsg,
    SetResistanceSimData,
    ShiftMsg,
    StartScanMsg,
    StopScanMsg,
    TelemetryStateData,
    TelemetryStateMsg,
    TrainerStateData,
    TrainerStateMsg,
    WorkoutResultData,
    WorkoutStateData,
    parse_incoming,
    unknown_type_of,
)
from bridge.openbikecontrol import Button
from bridge.pairings import (
    Pairing,
    PairingFileError,
    PairingStore,
    default_pairings_path,
    from_devices_file,
)
from bridge.profile_store import Profile, ProfileRequestError, ProfileStore
from bridge.profiles_desk import ProfilesDesk
from bridge.records_desk import RecordsDesk
from bridge.remote import DEFAULT_PORT, RemoteAddress, RemoteLink
from bridge.rides import RideLibrary
from bridge.rides_desk import RidesDesk
from bridge.route_library import RouteLibrary
from bridge.routes_desk import RoutesDesk
from bridge.session import FinishedRide, RideOwner, RideSession, SessionError
from bridge.sim_road import SimulatedRoad
from bridge.state import FusedState
from bridge.stopping import console_events
from bridge.trainer import NO_RIDE, TrainerDriver
from bridge.workout_library import WorkoutLibrary
from bridge.workouts_desk import SETS_THE_POWER, WorkoutsDesk
from physics.gears import DEFAULT_RATIOS, Drivetrain
from recording import recover_rides
from routes import Route, RouteError, load_route
from sensors import ble
from sensors.config import DeviceConfigError, load_devices
from sensors.control import TrainerControl
from sensors.sim import SIMULATED_DEVICES, SimulatedRadio, SimulatedRider
from sensors.sim_fleet import BY_KEY, FLEET, DeviceProfile, SimulatedFleet

if TYPE_CHECKING:
    from bridge.page import Page

log = structlog.get_logger(__name__)


# Sensors notify at 1-4 Hz, so the broadcast rate only sets how stale a frame
# can be when it reaches a client (50 ms at 20 Hz). Clients render at display
# rate by interpolating between frames; sending faster adds JSON, not
# information.
BROADCAST_HZ = 20
BROADCAST_PERIOD_S = 1.0 / BROADCAST_HZ

# In the home directory rather than relative to the current one, so that all
# rides end up together, a ride cut short by a crash is found again, and
# cleaning or deleting a checkout doesn't take rides with it.
DEFAULT_RIDES_DIR = Path.home() / "FreeWheel" / "rides"

# Next to them, as these are the rider's own files too.
DEFAULT_ROUTES_DIR = Path.home() / "FreeWheel" / "routes"
DEFAULT_WORKOUTS_DIR = Path.home() / "FreeWheel" / "workouts"
DEFAULT_PROFILES_FILE = Path.home() / "FreeWheel" / "profiles.json"

# At most one `sensor.discovered` per this many seconds; changes in between are
# collected into the next one.
DEVICES_PERIOD_S = 0.25

# How often to look for changes to report in `trainer.state` and `remote.state`.
# A rider watches the gear number while shifting, so it has to keep up.
STATE_PERIOD_S = 0.05

# How long the start waits for the rider's own routes and workouts to be read.
ROUTES_WAIT_S = 0.5

_OVERRULED = (
    "Something else changed the trainer's resistance, such as its own buttons or another app. "
    "FreeWheel has set it back."
)

# What `--simulate` starts with.
_SIMULATED_PAIRINGS = [
    Pairing(address=d.address, name=d.name, roles=[role], services=d.services)
    for d, role in zip(SIMULATED_DEVICES, ("trainer", "hr"), strict=True)
]

# Binding to 127.0.0.1 keeps other machines out, but not other *websites*:
# browsers let any page open a WebSocket to localhost, and WebSockets are
# exempt from the same-origin policy. Without an Origin check, any site open
# in the rider's browser could read their heart rate and send `control.*`
# messages to their trainer.
#
# Browsers always send `Origin` and pages can't forge it, so we accept only
# pages served from this machine. Native clients (`bridge.probe`,
# websocat) send no Origin at all and are accepted — anything already running
# locally outside a browser sandbox doesn't need our permission.
LOOPBACK_ORIGIN = re.compile(r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?")


# ---------------------------------------------------------------------------
# Logging — duplicated from sensors/cli.py for now. Extract if a third caller
# appears.
# ---------------------------------------------------------------------------


class _SkipHandshakeNoise(logging.Filter):
    """websockets logs an ERROR with full traceback for *every* TCP client
    that connects but doesn't complete the WebSocket handshake — security
    scanners, port probes, pages we refuse by Origin, etc. None of those
    are bugs in our server. Drop just that one message; real protocol errors
    use different log strings and still surface."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "opening handshake failed" not in record.getMessage()


def _configure_logging(verbose: bool) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(stream=sys.stderr, level=level, format="%(message)s")
    for noisy in ("bleak", "bleak.backends", "asyncio"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    logging.getLogger("websockets").setLevel(logging.WARNING)
    # On the handlers, not on the "websockets" logger: a logger's filters only
    # see records logged on that exact logger, and this message comes from
    # the child logger "websockets.server".
    for handler in logging.getLogger().handlers:
        handler.addFilter(_SkipHandshakeNoise())
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=False),
            # No colours in a file.
            structlog.dev.ConsoleRenderer(**({} if sys.stderr.isatty() else {"colors": False})),
        ],
        wrapper_class=structlog.make_filtering_bound_logger(level),
        logger_factory=structlog.PrintLoggerFactory(file=sys.stderr),
        cache_logger_on_first_use=True,
    )


# ---------------------------------------------------------------------------
# Time helper
# ---------------------------------------------------------------------------

# Monotonic millisecond clock used for the protocol's `ts` envelope and
# `telemetry.state.timestamp_ms`. Anchored at process start so values fit in
# uint53 forever (JS `Number.MAX_SAFE_INTEGER`) and don't leak wall-clock
# information.
_T0 = time.monotonic()


def _now_ms() -> int:
    return int((time.monotonic() - _T0) * 1000)


# ---------------------------------------------------------------------------
# Outbound message helpers
# ---------------------------------------------------------------------------


def _telemetry_envelope(state: FusedState, session: RideSession) -> str:
    now = _now_ms()
    msg = TelemetryStateMsg(
        type="telemetry.state",
        v=1,
        ts=now,
        data=TelemetryStateData(
            **state.snapshot(now),
            session_state=session.state,
            session_elapsed_s=session.elapsed_s,
            auto_paused=session.auto_paused,
            ride_id=session.ride_id,
            profile_id=session.profile_id,
        ),
    )
    return msg.model_dump_json()


def _route_envelope(route: Route) -> str:
    msg = RouteLoadedMsg(
        type="route.loaded",
        v=1,
        ts=_now_ms(),
        data=RouteLoadedData(
            id=route.id,
            name=route.name,
            total_distance_m=route.total_distance_m,
            is_loop=route.is_loop,
            biome=route.biome,
            # Centimetres are plenty for drawing and keep the message small.
            points=[
                RoutePointData(
                    distance_m=round(p.distance_m, 2),
                    x_m=round(p.x_m, 2),
                    y_m=round(p.y_m, 2),
                    elevation_m=round(p.elevation_m, 2),
                )
                for p in route.points
            ],
            climbs=[
                RouteClimbData(
                    name=climb.name,
                    start_m=round(climb.start_m, 2),
                    length_m=round(climb.length_m, 2),
                    gain_m=round(climb.gain_m, 1),
                )
                for climb in route.climbs
            ],
        ),
    )
    return msg.model_dump_json()


def _summary_envelope(
    ride: FinishedRide,
    ride_id: str | None,
    workout: WorkoutResultData | None,
    efforts: list[EffortData],
) -> str:
    total = ride.summary
    msg = SessionSummaryMsg(
        type="session.summary",
        v=1,
        ts=_now_ms(),
        data=SessionSummaryData(
            label=ride.label,
            profile_id=ride.rider and ride.rider.profile_id,
            rider_name=ride.rider and ride.rider.name,
            duration_s=total.duration_s,
            distance_m=total.distance_m,
            avg_power_w=total.avg_power_w,
            max_power_w=total.max_power_w,
            avg_hr_bpm=total.avg_hr_bpm,
            avg_cadence_rpm=total.avg_cadence_rpm,
            energy_kj=total.energy_kj,
            elevation_gain_m=total.elevation_gain_m,
            file_path=str(ride.path) if ride.path is not None else None,
            save_error=ride.save_error,
            ride_id=ride_id if ride.path is not None else None,
            workout=workout,
            efforts=efforts,
        ),
    )
    return msg.model_dump_json()


def _devices_envelope(devices: DeviceManager) -> str:
    msg = SensorDiscoveredMsg(type="sensor.discovered", v=1, ts=_now_ms(), data=devices.snapshot())
    return msg.model_dump_json()


def _trainer_envelope(data: TrainerStateData) -> str:
    return TrainerStateMsg(type="trainer.state", v=1, ts=_now_ms(), data=data).model_dump_json()


def _remote_envelope(data: RemoteStateData) -> str:
    return RemoteStateMsg(type="remote.state", v=1, ts=_now_ms(), data=data).model_dump_json()


def _remote_button_envelope(button: str, pressed: bool = True) -> str:
    data = RemoteButtonData(button=button, pressed=pressed)
    return RemoteButtonMsg(type="remote.button", v=1, ts=_now_ms(), data=data).model_dump_json()


def _error_envelope(code: ErrorCode, message: str, ref_type: str | None = None) -> str:
    msg = ErrorMsg(
        type="error",
        v=1,
        ts=_now_ms(),
        data=ErrorData(code=code, message=message, ref_type=ref_type),
    )
    return msg.model_dump_json()


# ---------------------------------------------------------------------------
# Inbound message dispatch
# ---------------------------------------------------------------------------


async def _handle_inbound(
    raw: str | bytes,
    state: FusedState,
    ws: ServerConnection,
    trainer: TrainerDriver,
    session: RideSession,
    clients: set[ServerConnection],
    devices: DeviceManager,
    desk: RidesDesk,
    routes_desk: RoutesDesk,
    workouts: WorkoutsDesk,
    profiles: ProfilesDesk,
    records: RecordsDesk,
    app: AppDesk | None = None,
) -> None:
    try:
        msg = parse_incoming(raw)
    except ValidationError as e:
        unknown = unknown_type_of(e)
        if unknown is not None:
            log.warning("inbound_unknown_type", type=unknown)
            await _safe_send(
                ws,
                _error_envelope(
                    "unknown_type", f"Unknown message type {unknown!r}.", ref_type=unknown
                ),
            )
        else:
            log.warning("inbound_invalid", error=str(e))
            await _safe_send(ws, _error_envelope("validation", str(e)))
        return

    if isinstance(msg, SetResistanceMsg):
        if isinstance(msg.data, SetResistanceSimData):
            state.set_gradient(msg.data.gradient_pct)
            trainer.follow_gradient()
            log.info(
                "set_gradient",
                gradient_pct=msg.data.gradient_pct,
                overridden_by_route=state.route is not None,
            )
        elif workouts.running:
            await _safe_send(ws, _error_envelope("not_ready", SETS_THE_POWER, ref_type=msg.type))
        elif session.state == "not_started":
            # Not left to the driver: a ride that starts before it gets there
            # would begin with this target.
            await _safe_send(ws, _error_envelope("not_ready", NO_RIDE, ref_type=msg.type))
        else:
            log.info("erg_requested", erg_watts=msg.data.erg_watts)
            trainer.request_erg(msg.data.erg_watts, _erg_error_reporter(ws, msg.type))
        return

    if isinstance(msg, ShiftMsg):
        if not workouts.shift(msg.data.steps):
            trainer.shift(msg.data.steps, _erg_error_reporter(ws, msg.type))
        return

    if isinstance(msg, ConnectDeviceMsg | DisconnectDeviceMsg):
        # Success is reported to every client, by `sensor.discovered`.
        act = devices.connect if isinstance(msg, ConnectDeviceMsg) else devices.disconnect
        try:
            act(msg.data.id, msg.data.role)
        except DeviceRequestError as e:
            log.warning("device_request_rejected", type=msg.type, error=str(e))
            await _safe_send(ws, _error_envelope("not_ready", str(e), ref_type=msg.type))
        return

    if isinstance(msg, StartScanMsg):

        async def report_scan(reason: str) -> None:
            await _safe_send(
                ws, _error_envelope("not_ready", reason, ref_type="control.start_scan")
            )

        devices.start_scan(msg.data.duration_s, report_scan)
        return

    if isinstance(msg, StopScanMsg):
        devices.stop_scan()
        return

    if isinstance(msg, SessionStartMsg):
        if session.state == "not_started" and (why := workouts.why_not_start(msg.data.ftp_w)):
            await _safe_send(ws, _error_envelope("validation", why, ref_type=msg.type))
            return
        try:
            profile = profiles.rider(msg.data.profile_id)
            rider = profile and RideOwner(profile.id, profile.name)
            session.start(msg.data.rider_mass_kg, msg.data.bike_mass_kg, msg.data.label, rider)
        except ProfileRequestError as e:
            await _safe_send(ws, _error_envelope("validation", str(e), ref_type=msg.type))
        except SessionError as e:
            await _refuse_session_command(ws, msg.type, e)
        except OSError as e:
            # Better no ride than one the rider believes is being saved.
            log.error("recording_impossible", error=str(e))
            await _safe_send(
                ws,
                _error_envelope("internal", f"Can't record the ride: {e}", ref_type=msg.type),
            )
        else:
            profiles.ride_started(profile)
            trainer.ride_started()
            workout = workouts.ride_started(msg.data.ftp_w)
            desk.ride_started(
                session.ride_id,
                msg.data.label,
                state.route,
                workout,
                rider,
                simulated=records.simulated,
            )
            records.ride_started(session.ride_id, rider)
            log.info(
                "session_start",
                label=msg.data.label,
                profile=msg.data.profile_id,
            )
        return

    if isinstance(msg, SessionPauseMsg | SessionResumeMsg):
        try:
            if isinstance(msg, SessionPauseMsg):
                session.pause()
            else:
                session.resume()
        except SessionError as e:
            await _refuse_session_command(ws, msg.type, e)
        else:
            trainer.ride_paused_or_resumed()
            log.info("session_" + session.state)
        return

    if isinstance(msg, SessionStopMsg):
        try:
            _finish_ride(session, trainer, clients, desk, workouts, records, save=msg.data.save)
        except SessionError as e:
            await _refuse_session_command(ws, msg.type, e)
        return

    if isinstance(msg, ErrorMsg):
        # The client is telling us it couldn't handle something we sent.
        log.warning(
            "client_error",
            code=msg.data.code,
            message=msg.data.message,
            ref_type=msg.data.ref_type,
        )
        return

    async def reply(payload: str) -> None:
        await _safe_send(ws, payload)

    if isinstance(msg, AppQuitMsg):
        if app is None:
            why = "This bridge isn't an app. Stop it where it was started."
            await reply(_error_envelope("not_ready", why, ref_type=msg.type))
        else:
            await app.quit(msg, ws, reply)
        return

    for each in (desk, routes_desk, workouts, profiles):
        if await each.handle(msg, reply):
            return

    # Unreachable while the branches above cover IncomingMessage; here so a
    # newly added message type fails loudly instead of being swallowed.
    log.error("unhandled_msg_type", type=msg.type)
    await _safe_send(
        ws,
        _error_envelope("internal", "Message type has no handler.", ref_type=msg.type),
    )


def _erg_error_reporter(ws: ServerConnection, ref_type: str) -> Callable[[str], Awaitable[None]]:
    async def report(reason: str) -> None:
        try:
            # Called from the trainer loop: a client that has stopped
            # reading must not hold up the resistance.
            async with asyncio.timeout(1):
                await _safe_send(ws, _error_envelope("not_ready", reason, ref_type=ref_type))
        except TimeoutError:
            log.warning("erg_error_undeliverable", reason=reason)

    return report


def _press_button(
    button: Button,
    trainer: TrainerDriver,
    session: RideSession,
    clients: set[ServerConnection],
    workouts: WorkoutsDesk,
) -> None:
    """A button on the remote. The bridge acts itself where it can: that works
    with the browser in the background, and once however many clients there are.
    Clients get the buttons that only mean something on a screen."""

    async def report(reason: str) -> None:
        broadcast(clients, _error_envelope("not_ready", reason, ref_type="control.set_resistance"))

    if button in ("harder", "easier"):
        steps = 1 if button == "harder" else -1
        if not workouts.shift(steps):
            trainer.shift(steps, report)
    elif button == "mode" and workouts.running:
        broadcast(
            clients,
            _error_envelope("not_ready", SETS_THE_POWER, ref_type="control.set_resistance"),
        )
    elif button == "mode":
        trainer.toggle_mode(report)
    elif button == "pause" and session.state == "riding":
        session.pause()
        trainer.ride_paused_or_resumed()
    elif button in ("pause", "resume"):
        # "Pause" is a toggle here, unlike in the protocol, because a remote has
        # one button for both. Without a ride there is nothing to do.
        if session.state == "paused":
            session.resume()
            trainer.ride_paused_or_resumed()
    else:
        broadcast(clients, _remote_button_envelope(button))


def _finish_ride(
    session: RideSession,
    trainer: TrainerDriver,
    clients: set[ServerConnection],
    desk: RidesDesk,
    workouts: WorkoutsDesk,
    records: RecordsDesk,
    *,
    save: bool,
) -> None:
    """End the ride and tell every client, not just the one that asked: the
    ride is over for all of them. Raises `SessionError` if there is none."""
    ride_id = session.ride_id
    ride = session.stop(save)
    workout = workouts.ride_finished()
    efforts = records.ride_finished(keep=save)
    trainer.ride_finished()
    log.info(
        "session_finished",
        duration_s=round(ride.summary.duration_s),
        distance_m=round(ride.summary.distance_m),
        # Whether a short distance was a weak ride or a fault, also when it isn't kept.
        avg_power_w=round(ride.summary.avg_power_w),
        max_power_w=round(ride.summary.max_power_w),
        file=str(ride.path) if ride.path is not None else None,
        save=save,
    )
    broadcast(clients, _summary_envelope(ride, ride_id, workout, efforts))
    desk.ride_finished(ride_id, saved=ride.path is not None, keep=save, workout=workout)
    records.ride_saved()


async def _refuse_session_command(ws: ServerConnection, type_: str, error: SessionError) -> None:
    log.info("session_command_refused", type=type_, reason=str(error))
    await _safe_send(ws, _error_envelope("not_ready", str(error), ref_type=type_))


async def _safe_send(ws: ServerConnection, payload: str) -> None:
    try:
        await ws.send(payload)
    except ConnectionClosed:
        pass


# ---------------------------------------------------------------------------
# Broadcast loop
# ---------------------------------------------------------------------------


async def _broadcast_loop(
    state: FusedState,
    session: RideSession,
    clients: set[ServerConnection],
    workouts: WorkoutsDesk,
    auto_pause: AutoPause,
    trainer: TrainerDriver,
    records: RecordsDesk,
) -> None:
    """Advance the ride and push `telemetry.state` to every connected client,
    at BROADCAST_HZ."""
    loop = asyncio.get_running_loop()
    next_tick = loop.time()
    while True:
        # Schedule against a fixed timeline rather than sleeping a full period
        # after each send, so the work done per tick doesn't lower the rate.
        next_tick += BROADCAST_PERIOD_S
        delay = next_tick - loop.time()
        if delay < 0:
            # We fell behind (laptop slept, debugger paused): skip the missed
            # ticks instead of bursting to catch up.
            next_tick = loop.time()
            delay = 0
        await asyncio.sleep(delay)

        try:
            # Before the client check: the ride goes on with nobody watching.
            state.advance()
            session.tick()
            records.tick()
            workouts.tick()
            if auto_pause.tick():
                trainer.ride_paused_or_resumed()
                log.info("session_" + session.state, by="auto-pause")
            if not clients:
                continue
            # `broadcast` never awaits, so a client that reads slowly can't
            # hold up everyone else's telemetry. Its frames queue in its own
            # write buffer, and websockets' keepalive ping closes it if it
            # has stalled completely.
            broadcast(clients, _telemetry_envelope(state, session))
        except Exception:
            # One bad frame must not end the loop — nothing would restart it
            # and every client would silently stop receiving telemetry.
            log.exception("broadcast_failed")


async def _devices_loop(devices: DeviceManager, clients: set[ServerConnection]) -> None:
    """Tell every client whenever the devices change."""
    while True:
        await devices.changed.wait()
        devices.changed.clear()
        try:
            broadcast(clients, _devices_envelope(devices))
        except Exception:
            log.exception("devices_broadcast_failed")
        await asyncio.sleep(DEVICES_PERIOD_S)


async def _state_loop(
    trainer: TrainerDriver,
    remote_state: Callable[[], RemoteStateData],
    workouts: WorkoutsDesk,
    records: RecordsDesk,
    clients: set[ServerConnection],
) -> None:
    """Tell every client whenever the trainer's, the remote's or the workout's
    state changes. During a workout that is once a second, as its time runs out.
    The same for the climbs and laps under way, where it is less often.

    Compares instead of waiting for an event because parts of it change deep in
    a connection, on the device's initiative."""
    trainer_state: TrainerStateData | None = None
    remote: RemoteStateData | None = None
    workout: WorkoutStateData | None = None
    efforts: EffortsStateData | None = None
    while True:
        try:
            # Before the trainer's, so that a client knows whose target that is.
            if (due := workouts.snapshot()) != workout:
                workout = due
                broadcast(clients, workouts.state_envelope(due))
            if (times := records.snapshot()) != efforts:
                efforts = times
                broadcast(clients, records.state_envelope(times))
            if (current := trainer.snapshot()) != trainer_state:
                trainer_state = current
                broadcast(clients, _trainer_envelope(current))
            if (now := remote_state()) != remote:
                remote = now
                broadcast(clients, _remote_envelope(now))
        except Exception:
            log.exception("state_broadcast_failed")
        await asyncio.sleep(STATE_PERIOD_S)


def _log_task_exit(task: asyncio.Task) -> None:
    """The simulated ride runs forever, so anything but cancellation is a bug
    that would otherwise stay invisible: an unawaited task's exception is only
    reported when it's garbage collected."""
    if not task.cancelled() and task.exception() is not None:
        log.error("task_crashed", task=task.get_name(), error=repr(task.exception()))


# ---------------------------------------------------------------------------
# Main run loop
# ---------------------------------------------------------------------------


async def _run_bridge(
    devices: list[dict[str, Any]],
    host: str,
    port: int,
    extra_origins: tuple[str, ...] = (),
    *,
    simulated_rider: SimulatedRider | None = None,
    fleet: Sequence[DeviceProfile] | None = None,
    route: Route | None = None,
    routes: RouteLibrary | None = None,
    workouts_dir: Path | None = None,
    rides_dir: Path | None = None,
    profiles_file: Path | None = None,
    store: PairingStore | None = None,
    drivetrain: Drivetrain | None = None,
    remote: RemoteAddress | Literal["auto", "off"] = "off",
    page: Page | None = None,
    hold: Hold | None = None,
    app: App | None = None,
    listener: socket.socket | None = None,
) -> None:
    """Connects the devices in `store` and keeps it up to date. Without one it
    starts with `devices` (the format of a devices file), or with the simulated
    ones if there is a `simulated_rider`, and remembers nothing. With a `fleet`, those
    devices are in range instead, and none is chosen. `route` is the
    one to start with, None for a free ride; clients can switch to those in
    `routes`.
    `page` is the web client to serve on the same port, `hold` what keeps the
    computer awake during a ride. As an `app` it can be quit from its page and its
    small window, and stops by itself when it was forgotten. `listener` is a socket that already listens on
    `host` and `port`."""
    if fleet is not None:
        pairings = []
    elif simulated_rider is not None:
        pairings = _SIMULATED_PAIRINGS
    elif store is not None:
        pairings = store.load()
    else:
        pairings = from_devices_file(devices)

    rides_dir = rides_dir or DEFAULT_RIDES_DIR
    for path in recover_rides(rides_dir):
        log.info("ride_recovered", file=str(path))

    state = FusedState(route=route)
    session = RideSession(state, rides_dir)
    clients: set[ServerConnection] = set()

    def ride_as(rider: Profile | None) -> None:
        """What this rider wants of the ride; the defaults for someone unknown."""
        auto_pause.enabled = rider is None or rider.auto_pause
        trainer.set_difficulty(100 if rider is None else rider.trainer_difficulty_pct)
        ghosts.follow(rider)

    profiles = ProfilesDesk(
        ProfileStore(profiles_file or DEFAULT_PROFILES_FILE),
        session,
        ride_as=ride_as,
        publish=lambda payload: broadcast(clients, payload),
        clock_ms=_now_ms,
    )
    rides = RideLibrary(rides_dir)
    desk = RidesDesk(
        rides,
        publish=lambda payload: broadcast(clients, payload),
        clock_ms=_now_ms,
        find_rider=profiles.rider,
    )
    routes = routes or RouteLibrary(DEFAULT_ROUTES_DIR)
    ghosts = GhostDesk(
        rides,
        state,
        session,
        publish=lambda payload: broadcast(clients, payload),
        clock_ms=_now_ms,
        simulated=simulated_rider is not None,
    )
    records = RecordsDesk(
        rides,
        state,
        session,
        roads=lambda: routes.roads,
        publish=lambda payload: broadcast(clients, payload),
        clock_ms=_now_ms,
        simulated=simulated_rider is not None,
        listed=ghosts.refresh,
    )
    routes_desk = RoutesDesk(
        routes,
        state,
        session,
        publish=lambda payload: broadcast(clients, payload),
        route_envelope=_route_envelope,
        clock_ms=_now_ms,
        listed=records.publish_list,
    )
    control = TrainerControl()
    control.on_overruled = lambda: broadcast(
        clients, _error_envelope("not_ready", _OVERRULED, ref_type="control.set_resistance")
    )
    trainer = TrainerDriver(state, control, drivetrain, ride=lambda: session.state)
    workouts = WorkoutsDesk(
        WorkoutLibrary(workouts_dir or DEFAULT_WORKOUTS_DIR),
        state,
        session,
        trainer,
        publish=lambda payload: broadcast(clients, payload),
        clock_ms=_now_ms,
    )
    auto_pause = AutoPause(state, session, lambda: workouts.has_target)
    # So that clients normally get the lists as they connect. Many or long files
    # of the rider's own shouldn't hold up the start, though.
    reading = [
        asyncio.create_task(routes_desk.open(), name="routes"),
        asyncio.create_task(workouts.open(), name="workouts"),
        asyncio.create_task(records.open(), name="records"),
    ]
    await asyncio.wait(reading, timeout=ROUTES_WAIT_S)

    def on_released(service: ble.ServiceKey) -> None:
        # Power and cadence decay by themselves in a moment; the last heart
        # rate would stay a while longer although the strap has been put away.
        if service == "hr":
            state.hr_bpm = None

    simulated: SimulatedRadio | SimulatedFleet | None = None
    if simulated_rider is not None:
        simulated_rider.road = SimulatedRoad(state, trainer)
        simulated = (
            SimulatedRadio(simulated_rider)
            if fleet is None
            else SimulatedFleet(simulated_rider, fleet)
        )
    manager = DeviceManager(
        simulated or ble, state.ingest, control=control, on_released=on_released, store=store
    )

    def on_button(button: Button) -> None:
        if app_desk is not None:
            app_desk.remote_pressed()
        _press_button(button, trainer, session, clients, workouts)

    link: RemoteLink | None = None
    if remote != "off":
        link = RemoteLink(
            None if remote == "auto" else remote,
            on_button,
            lambda button: broadcast(clients, _remote_button_envelope(button, pressed=False)),
        )

    def remote_state() -> RemoteStateData:
        return RemoteStateData(state="off") if link is None else link.snapshot()

    def pedalling() -> bool:
        """The least sign of it: this is about ending a ride that nobody rides."""
        power_w, cadence_rpm = state.effort(time.monotonic())
        return (power_w or 0) >= STOPPED_W or cadence_rpm >= STOPPED_RPM

    app_desk = app and AppDesk(
        app,
        port,
        lambda: session.state,
        pedalling,
        clock_ms=_now_ms,
    )

    async def handler(ws: ServerConnection) -> None:
        peer = ws.remote_address
        log.info("client_connected", peer=str(peer))
        try:
            # Before joining the broadcast, so that a client knows the road
            # by the time the first `route_position_m` arrives.
            # No `await` from here to `add`, or a change could slip through.
            if state.route is not None:
                broadcast({ws}, _route_envelope(state.route))
            if (routes_list := routes_desk.list_envelope()) is not None:
                broadcast({ws}, routes_list)
            if (workouts_list := workouts.list_envelope()) is not None:
                broadcast({ws}, workouts_list)
            if (profiles_list := profiles.list_envelope()) is not None:
                broadcast({ws}, profiles_list)
            if (records_list := records.list_envelope()) is not None:
                broadcast({ws}, records_list)
            for payload in ghosts.envelopes():
                broadcast({ws}, payload)
            broadcast({ws}, workouts.state_envelope(workouts.snapshot()))
            broadcast({ws}, records.state_envelope(records.snapshot()))
            broadcast({ws}, _devices_envelope(manager))
            broadcast({ws}, _trainer_envelope(trainer.snapshot()))
            broadcast({ws}, _remote_envelope(remote_state()))
            if app_desk is not None:
                app_desk.welcome(ws)
            clients.add(ws)
            async for raw in ws:
                await _handle_inbound(
                    raw,
                    state,
                    ws,
                    trainer,
                    session,
                    clients,
                    manager,
                    desk,
                    routes_desk,
                    workouts,
                    profiles,
                    records,
                    app_desk,
                )
        except ConnectionClosed:
            pass
        finally:
            clients.discard(ws)
            if app_desk is not None:
                app_desk.leave(ws)
            if not clients:
                manager.stop_scan()  # nobody is looking any more
            log.info("client_disconnected", peer=str(peer))

    # None = "no Origin header", i.e. a non-browser client.
    origins = [None, LOOPBACK_ORIGIN, *extra_origins]

    def log_refusal(_ws: ServerConnection, request: Request, response: Response) -> None:
        # websockets refuses a bad Origin by itself, but silently — and "my
        # page can't connect" is undiagnosable without this line.
        if response.status_code == 403:
            log.warning(
                "origin_refused",
                origin=request.headers.get("Origin"),
                hint="pass --allow-origin to accept this page",
            )

    def serve_page(_ws: ServerConnection, request: Request) -> Response | None:
        if page is None:
            return None
        response = page.respond(request, extra_origins)
        asked_for = response is not None and response.status_code == HTTPStatus.OK
        if asked_for and app_desk is not None and request.path.partition("?")[0] == "/":
            app_desk.page_asked_for()
        return response

    async with serve(
        handler,
        **({"host": host, "port": port} if listener is None else {"sock": listener}),
        origins=origins,
        max_size=MAX_MESSAGE_BYTES,
        process_request=serve_page,
        # Compressing a large file takes a quarter of a second, in which nothing
        # else here runs, the trainer's control included.
        compression=None,
        process_response=log_refusal,
    ) as listening:
        # Only now that the port is ours: a second bridge, started by mistake,
        # must not take the trainer and the remote away from the first.
        manager.restore(pairings)
        background = [
            *reading,
            asyncio.create_task(
                _broadcast_loop(state, session, clients, workouts, auto_pause, trainer, records),
                name="broadcast",
            ),
            asyncio.create_task(trainer.run(), name="trainer-driver"),
            asyncio.create_task(_devices_loop(manager, clients), name="devices"),
            asyncio.create_task(
                _state_loop(trainer, remote_state, workouts, records, clients), name="state"
            ),
        ]
        if link is not None:
            background.append(asyncio.create_task(link.run(), name="remote"))
        if app_desk is not None:
            background.append(asyncio.create_task(app_desk.run(), name="app"))
        window: asyncio.Task | None = None
        if app is not None and app.window is not None:
            window = asyncio.create_task(app.window.run(app_desk.window_says), name="window")
        if hold is not None:
            awake = KeepAwake(hold, lambda: session.state)
            background.append(asyncio.create_task(awake.run(), name="keep-awake"))
        if simulated is not None:
            ride_task = asyncio.create_task(simulated.run(), name="simulated-ride")
            ride_task.add_done_callback(_log_task_exit)
            background.append(ride_task)
        log.info(
            "bridge_listening",
            host=host,
            port=port,
            devices=len(pairings),
            simulated=simulated_rider is not None,
            broadcast_hz=BROADCAST_HZ,
            route=route.name if route is not None else None,
            rides_dir=str(rides_dir),
        )
        if page is not None:
            page.announce(port)
        _warn_if_open([s.getsockname()[0] for s in listening.sockets])
        try:
            # Run until cancelled, or until the app is told to quit.
            await (asyncio.Future() if app_desk is None else app_desk.quitting.wait())
        finally:
            if session.state != "not_started":
                _finish_ride(session, trainer, clients, desk, workouts, records, save=True)
            if app_desk is not None:
                app_desk.closing()
            for t in background:
                t.cancel()
            await asyncio.gather(*background, return_exceptions=True)
            try:
                await manager.close()
            finally:
                # Last, so that somebody who waits sees that it isn't done yet.
                if window is not None:
                    window.cancel()
                    await asyncio.gather(window, return_exceptions=True)


def _warn_if_open(addresses: list[str]) -> None:
    """Say so if others can get at the bridge, going by where it really listens."""
    # Without a "%en0", which names the network card.
    outside = [a for a in addresses if not ip_address(a.partition("%")[0]).is_loopback]
    if not outside:
        return
    click.secho(
        f"\nWarning: the bridge listens on {', '.join(outside)}, not only on this computer. "
        "Anyone on that network can control the trainer and the ride, and see and change "
        "riders and rides. There is no password. If you don't want that, start it "
        "without --host.\n",
        fg="yellow",
        bold=True,
        err=True,
    )


async def _until_signalled(
    bridge: Coroutine[Any, Any, None], quitting: asyncio.Event | None = None
) -> None:
    """Run the bridge until it is told to stop, and let it shut down properly:
    save the ride and let go of the trainer. Ctrl+C is `asyncio.run`'s job; this
    adds `kill` and the closing of the terminal window, on Windows too
    (`bridge.stopping`), and the end of the session on Linux (`bridge.logind`).
    A bridge that waits for `quitting` ends by that instead of being cancelled."""
    loop = asyncio.get_running_loop()
    task = asyncio.current_task()
    stopping = False

    def stop(name: str) -> None:
        nonlocal stopping
        if stopping:
            return
        stopping = True
        if name == "SIGHUP":
            # The terminal is gone, and logging to it would raise.
            with suppress(OSError):
                os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stderr.fileno())
        log.info("stopping", signal=name)
        if quitting is None:
            task.cancel()
        else:
            # The same way as from the page. If that is where it came from first, nothing
            # is cut off: the bridge may be with the trainer.
            quitting.set()

    for name in ("SIGTERM", "SIGHUP"):
        number = getattr(signal, name, None)  # Windows has no SIGHUP
        if number is None or signal.getsignal(number) is signal.SIG_IGN:  # nohup
            continue
        with suppress(NotImplementedError, RuntimeError):  # Windows; not the main thread
            loop.add_signal_handler(number, stop, name)
    try:
        with console_events(lambda name: loop.call_soon_threadsafe(stop, name)):
            async with end_of_session(stop):
                await bridge
    except asyncio.CancelledError:
        if not stopping:
            raise


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _mention_devices_file(store: PairingStore) -> None:
    """Older versions took over a `./devices.toml` by themselves. No device is
    used any more that the rider hasn't chosen, so only say how to use it."""
    if not store.exists() and Path("devices.toml").is_file():
        log.info(
            "devices_file_not_used",
            path="devices.toml",
            hint="choose your devices in the app, or pass --devices devices.toml",
        )


def _load_route_option(
    route_path: Path | None, no_route: bool, library: RouteLibrary
) -> Route | None:
    """The route to start with: from the command line, or the one chosen last."""
    if no_route:
        if route_path is not None:
            raise click.UsageError("--route and --no-route can't be used together.")
        return None
    if route_path is None:
        route = library.load_chosen()
        if route is None:
            return None
    else:
        try:
            route = replace(load_route(route_path), id=library.give(route_path))
        except RouteError as e:
            raise click.ClickException(str(e)) from e
    log.info(
        "route_loaded",
        name=route.name,
        distance_m=round(route.total_distance_m),
        is_loop=route.is_loop,
        points=len(route.points),
        id=route.id,
    )
    return route


def _parse_gear_ratios(
    _ctx: click.Context, _param: click.Parameter, value: str | None
) -> Drivetrain | None:
    if value is None:
        return None
    try:
        return Drivetrain.of([_ratio(part) for part in value.split(",")])
    except (ValueError, ZeroDivisionError) as e:
        raise click.BadParameter(str(e)) from e


def _parse_remote(
    _ctx: click.Context, _param: click.Parameter, value: str | None
) -> RemoteAddress | Literal["auto", "off"] | None:
    if value is None or value in ("auto", "off"):
        return value
    host, colon, port = value.rpartition(":")
    if not colon:
        host, port = value, str(DEFAULT_PORT)
    if not host or not port.isdigit() or not 0 < int(port) < 65536:
        raise click.BadParameter("expected auto, off, HOST or HOST:PORT")
    return RemoteAddress(host.strip("[]"), int(port))


def _parse_origins(
    _ctx: click.Context, _param: click.Parameter, value: tuple[str, ...]
) -> tuple[str, ...]:
    return tuple(_origin(text) for text in value)


def _origin(address: str) -> str:
    """The origin of a page, exactly as browsers send it, from the page's address."""
    example = "expected the address of a page, like https://someone.github.io"
    try:
        parts = urlsplit(address.strip())
        host, port = parts.hostname or "", parts.port
        host = host.encode("idna").decode()
    except ValueError as e:
        raise click.BadParameter(f"{address!r}: {example}") from e
    # No `*`: that would let every website ride along. And `null` is not one
    # page, but any file and any sandboxed frame of any site.
    if parts.scheme not in ("http", "https") or parts.username is not None or not host:
        raise click.BadParameter(f"{address!r}: {example}")
    if not re.fullmatch(r"[a-z0-9._:-]+", host):
        raise click.BadParameter(f"{address!r}: one page's address, without wildcards")
    if ":" in host:
        host = f"[{host}]"
    default = {"http": 80, "https": 443}[parts.scheme]
    return f"{parts.scheme}://{host}" + ("" if port in (None, default) else f":{port}")


def _parse_fleet(
    _ctx: click.Context, _param: click.Parameter, value: str | None
) -> tuple[DeviceProfile, ...] | None:
    if value is None:
        return None
    if value == "all":
        return FLEET
    keys = dict.fromkeys(key.strip() for key in value.split(","))
    if unknown := [key for key in keys if key not in BY_KEY]:
        known = "\n".join(f"  {p.key:<16} {p.about}" for p in FLEET)
        raise click.BadParameter(f"no {', '.join(unknown)!r}. There are:\n{known}")
    return tuple(BY_KEY[key] for key in keys)


def _ratio(text: str) -> float:
    front, _, rear = text.partition("/")
    return float(front) / float(rear or 1)


@click.command()
@click.option(
    "--devices",
    "devices_path",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    help=(
        "Use exactly the BLE devices in this TOML file, and don't remember changes "
        "made by clients. [default: the devices paired earlier]"
    ),
)
@click.option(
    "--paired-devices",
    "pairings_path",
    type=click.Path(dir_okay=False, path_type=Path),
    show_default="paired-devices.json in the user's application data folder",
    help="File in which the bridge remembers paired devices.",
)
@click.option(
    "--simulate",
    is_flag=True,
    help="Generate a fake ride instead of reading BLE devices. Excludes --devices.",
)
@click.option(
    "--seed",
    type=int,
    help="Replay the same simulated ride every time. Needs --simulate. [default: random]",
)
@click.option(
    "--fleet",
    metavar="[all|NAMES]",
    callback=_parse_fleet,
    help=(
        "With --simulate: start with nothing paired and these devices in range, to try "
        "other people's hardware, e.g. erg-only,pedals,watch. A wrong name lists them all."
    ),
)
@click.option(
    "--route",
    "route_path",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    show_default="the route chosen in the app last time, at first the demo loop",
    help="GPX file to start with. Clients can still switch to another route.",
)
@click.option(
    "--no-route",
    is_flag=True,
    help="Start with a free ride: no course, the gradient is whatever the client sets.",
)
@click.option(
    "--routes-dir",
    type=click.Path(file_okay=False, path_type=Path),
    show_default="~/FreeWheel/routes",
    help="Where your own GPX files and the chosen route are kept. Created if needed.",
)
@click.option(
    "--workouts-dir",
    type=click.Path(file_okay=False, path_type=Path),
    show_default="~/FreeWheel/workouts",
    help="Where your own .zwo workouts are kept. Created if needed.",
)
@click.option(
    "--rides-dir",
    type=click.Path(file_okay=False, path_type=Path),
    show_default="~/FreeWheel/rides",
    help="Where to save rides. Created if needed.",
)
@click.option(
    "--profiles-file",
    type=click.Path(dir_okay=False, path_type=Path),
    show_default="~/FreeWheel/profiles.json",
    help="File with the riders and their settings. Created if needed.",
)
@click.option(
    "--gear-ratios",
    "drivetrain",
    metavar="LIST",
    callback=_parse_gear_ratios,
    show_default=f"{len(DEFAULT_RATIOS)} gears from {DEFAULT_RATIOS[0]} to {DEFAULT_RATIOS[-1]}",
    help=(
        "Virtual gears, as front/rear teeth or as numbers: 34/30,34/25,50/17,50/11. "
        "Rides start in the one closest to 2.4, which feels like the trainer without gears."
    ),
)
@click.option(
    "--remote",
    metavar="[auto|off|HOST[:PORT]]",
    callback=_parse_remote,
    show_default="auto, or off with --simulate",
    help=(
        "BikeControl, for shifting with a Zwift remote: search for it on this computer "
        "and the local network, don't, or connect to this address."
    ),
)
@click.option(
    "--host",
    default="127.0.0.1",
    show_default=True,
    help=(
        "Address of this computer to listen on. With any but the default, everyone on that "
        "network can control the trainer and the ride: there is no password."
    ),
)
@click.option("--port", default=8765, show_default=True, type=int, help="WebSocket port.")
@click.option(
    "--allow-origin",
    "extra_origins",
    multiple=True,
    metavar="ADDRESS",
    callback=_parse_origins,
    help=(
        "Address of a web client that isn't served from this computer but may connect, e.g. "
        "https://someone.github.io or http://192.168.1.20:5173. Repeatable. All pages of "
        "that site may then connect. Pages served from localhost always may."
    ),
)
@click.option(
    "--no-keep-awake",
    is_flag=True,
    help="Let the computer fall asleep during a ride if it wants to.",
)
@click.option("-v", "--verbose", is_flag=True, help="DEBUG-level logs.")
def main(
    devices_path: Path | None,
    pairings_path: Path | None,
    simulate: bool,
    seed: int | None,
    fleet: tuple[DeviceProfile, ...] | None,
    route_path: Path | None,
    no_route: bool,
    routes_dir: Path | None,
    workouts_dir: Path | None,
    rides_dir: Path | None,
    profiles_file: Path | None,
    drivetrain: Drivetrain | None,
    remote: RemoteAddress | Literal["auto", "off"] | None,
    host: str,
    port: int,
    extra_origins: tuple[str, ...],
    no_keep_awake: bool,
    verbose: bool,
    page: Page | None = None,
    app: App | None = None,
    listener: socket.socket | None = None,
) -> None:
    """Run the FreeWheel WebSocket bridge."""
    if seed is not None and not simulate:
        raise click.UsageError("--seed only makes sense together with --simulate.")
    if fleet is not None and not simulate:
        raise click.UsageError("--fleet only makes sense together with --simulate.")
    if simulate and devices_path is not None:
        raise click.UsageError("--simulate and --devices can't be used together.")
    if pairings_path is not None and (simulate or devices_path is not None):
        raise click.UsageError("--simulate and --devices remember nothing; drop --paired-devices.")
    _configure_logging(verbose)

    library = RouteLibrary(routes_dir or DEFAULT_ROUTES_DIR)
    route = _load_route_option(route_path, no_route, library)
    # One source of devices per run: simulated, the given file, or the store.
    devices: list[dict[str, Any]] = []
    store: PairingStore | None = None
    if devices_path is not None:
        try:
            devices = load_devices(devices_path)
        except DeviceConfigError as e:
            raise click.ClickException(str(e)) from e
        log.info("devices_loaded", count=len(devices), path=str(devices_path))
    elif not simulate:
        store = PairingStore(pairings_path or default_pairings_path())
        _mention_devices_file(store)
    rider = SimulatedRider(seed) if simulate else None

    try:
        asyncio.run(
            _until_signalled(
                _run_bridge(
                    devices,
                    host,
                    port,
                    extra_origins,
                    simulated_rider=rider,
                    fleet=fleet,
                    route=route,
                    routes=library,
                    workouts_dir=workouts_dir,
                    rides_dir=rides_dir,
                    profiles_file=profiles_file,
                    store=store,
                    drivetrain=drivetrain,
                    # A trial run shouldn't take the remote away from a real one.
                    remote=remote or ("off" if simulate else "auto"),
                    page=page,
                    hold=None if no_keep_awake else hold_for_this_system(),
                    app=app,
                    listener=listener,
                ),
                None if app is None else app.quitting,
            )
        )
    except PairingFileError as e:
        raise click.ClickException(str(e)) from e
    except OSError as e:
        if e.errno != errno.EADDRINUSE:
            raise
        raise click.ClickException(
            f"port {port} is already in use, most likely by a bridge that is still running. "
            "Stop that one first, or choose another --port."
        ) from e
    except KeyboardInterrupt:
        click.echo("interrupted", err=True)


if __name__ == "__main__":
    main()
