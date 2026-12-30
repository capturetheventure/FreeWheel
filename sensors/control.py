"""Trainer control — writes resistance targets over the connection that streams its data.

`sensors.ble.stream` owns the `BleakClient` and its reconnect loop. Pass it a
`TrainerControl` and it runs `TrainerControl.session(client)` next to the
notifications for as long as that connection lasts; without one, the
connection stays read-only.

    control = TrainerControl()
    asyncio.create_task(stream(address, "trainer", on_reading, control=control))
    ...
    await control.apply(TargetPower(220))       # ERG
    await control.apply(Simulation(4.5))        # gradient

Trainers differ in what they can be told ([FTMS] 4.3.1.2, 4.16.1), so everything
goes by what the connected one reports, corrected by what it answers:

    a power    if it takes target powers. If not, ERG is refused with a reason.
    a road     as a gradient, if it simulates; else as a resistance level, which
               has no unit, so hills are only roughly like hills; else not at all:
               then the trainer is left to its own ways, see `_leave_alone`.

What it doesn't report is tried. "Op code not supported" settles it, and "invalid
parameter" to a gradient means that its limit is lower, so we look for that.

Each connection starts by requesting control and re-applying `target`,
because the trainer forgets both when the link drops ([FTMS] 4.16.2.1).
Many trainers keep the resistance itself, though, so a connection that we close
ends by asking for a flat road.

Nothing here ends the telemetry stream. If the trainer stops cooperating, we
take control again on the same connection: at once the first time, because the
resistance is stuck until then, and at growing intervals if that doesn't help.

Timeouts deviate from the profile spec ([FTMP] v1.0.1, 4.4.14.3), which says
to wait 30 s for a response and then to reconnect:
  * We report failure after 3 s, since a rider is waiting for the answer. A
    trainer that is still working on the old request refuses the next write
    ([FTMS] 4.16.3), and we try again later.
  * We don't reconnect, since that would interrupt the ride's telemetry.
  * A trainer that takes a kind of request several times without ever answering is
    believed to have obeyed. Bluetooth itself confirms that the request arrived.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from math import inf, isfinite
from typing import Literal, TypeVar

import structlog
from bleak import BleakClient
from bleak.exc import BleakError

from sensors import gatt
from sensors.profiles import device_info
from sensors.profiles import ftms_control as fc

log = structlog.get_logger(__name__)

T = TypeVar("T")

RESPONSE_TIMEOUT_S = 3.0
# Subscribing and the first write may open the OS pairing dialog (the control
# point can require encryption), so they get the spec's full 30 s.
SETUP_TIMEOUT_S = 30.0
# All the reads we could do without, together: the rider waits for control.
OPTIONAL_TIMEOUT_S = 5.0
# Pauses before taking control again, after the first time: 1, 2, 4 ... 30 s.
RETRY_INITIAL_S = 1.0
RETRY_MAX_S = 30.0
# How long closing a connection may wait for the trainer to let go.
CLOSE_TIMEOUT_S = 2.0

# So many requests of one kind without an answer, and we stop expecting one.
UNANSWERED_LIMIT = 3
# A write that fails now and then, as on some trainers, and a request that can't be
# carried out for the moment are repeated once, after this long.
SECOND_TRY_S = 0.5
# Status messages this soon after a request are most likely about it. After that, a
# target that isn't ours was set by the trainer's buttons or another app. We set
# ours again, but not more often than every `OVERRULE_S`, or two apps would fight, and
# not more than so many times for one target: if that doesn't help, it is only how
# this trainer reports.
ECHO_S = 2.0
OVERRULE_S = 10.0
OVERRULE_LIMIT = 3
# Trainers that hang up on whoever writes too often: when a connection this short
# ends this soon after a write, twice in a row, writes are spaced out. A link that
# merely breaks does so some time after the last write that got through.
SHORT_CONNECTION_S = 60.0
HASTY_DROP_S = 1.0
SLOW_PACE_S = 1.0
MAX_PACE_S = 4.0

# Where to look for the limit of a trainer that refuses a gradient.
_GENTLER_PCT = (20.0, 15.0, 12.0, 10.0, 8.0, 6.0, 4.0, 2.0, 0.0)
# A resistance level has no unit: this share of the range stands for a flat road,
# and each percent of gradient adds so much.
LEVEL_WHEN_FLAT = 0.15
LEVEL_PER_PCT = 0.0425

# Steeper than any road. Trainers simulate far less and limit it themselves;
# this only stops a nonsense value from a client from reaching the wire.
MAX_GRADE_PCT = 40.0

# Conventional values for a road bike on tarmac. The trainer's firmware uses
# them for its own resistance model; the ride's speed doesn't depend on them.
_CRR = 0.004
_CW = 0.51

# Status messages that tell the target in force.
_TARGET_CHANGED = (
    fc.StatusCode.TARGET_POWER_CHANGED,
    fc.StatusCode.SIMULATION_PARAMETERS_CHANGED,
)

_BLE_ERRORS = (TimeoutError, BleakError, OSError)


@dataclass(frozen=True)
class TargetPower:
    """ERG: hold this power whatever the cadence."""

    watts: int


@dataclass(frozen=True)
class Simulation:
    """Resist like a road of this gradient."""

    gradient_pct: float


Target = TargetPower | Simulation


# How a road is felt: as a gradient, as a resistance level, or not at all.
RoadFeel = Literal["gradient", "level", "none"]

# none         no trainer is connected
# asking       it is, and hasn't said yet whether it lets us control it
# granted      it does what it is told, as far as it can
# blocked      it said no, or nothing; we keep asking
# unsupported  it only measures
ControlState = Literal["none", "asking", "granted", "blocked", "unsupported"]


class TrainerControlError(Exception):
    """The trainer isn't doing what was asked. The message is for the rider."""


class TrainerRefusedError(TrainerControlError):
    """The trainer answered "no"; asking for the same thing again won't help."""


class _NoAnswerError(TrainerControlError):
    """The request arrived, but no answer came."""


@dataclass(frozen=True)
class TrainerInfo:
    """What the trainer says it is. None where it doesn't say."""

    model: str | None = None
    firmware: str | None = None


class TrainerControl:
    def __init__(self) -> None:
        # What the trainer should be doing. Applied at the start of every
        # connection, so it may be set while there is none.
        self.target: Target | None = None
        # What the trainer has acknowledged on the current connection.
        self.applied: Target | None = None

        # Of the trainer connected last, once it has been asked.
        self.info = TrainerInfo()

        # Called when something else has changed the trainer, and we change it back.
        self.on_overruled: Callable[[], None] | None = None

        self._client: BleakClient | None = None
        self._address: str | None = None
        self._subscribed = False
        self._in_control = False
        self._has_control_point = True
        self._problem: str | None = None
        # The last target sent, acknowledged or not: what the trainer may be
        # holding, also after we have lost control of it.
        self._sent: Target | None = None
        # The last request it acknowledged.
        self._acknowledged: bytes | None = None
        # Whether the trainer may be holding a power, also from before a reconnect.
        self._holding = False
        self._stopped = False  # by the rider, on the trainer

        self._features: fc.TargetSettingFeatures | None = None
        self._cannot: set[fc.OpCode] = set()  # as its answers have shown
        self._power_range: fc.PowerRange | None = None
        self._level_range: fc.ResistanceRange | None = None
        self._two_byte_level: bool | None = None  # None: not found out yet
        self._steepest_pct = MAX_GRADE_PCT
        self._steepest_descent_pct = -MAX_GRADE_PCT
        # The steepest it has taken on this connection, down and up.
        self._taken_pct = (0.0, 0.0)

        self._unanswered: Counter[int] = Counter()  # in a row, by op code
        self._pace_s = 0.0
        self._hasty_drops = 0
        self._written_at = -inf
        self._overruled_at = -inf
        # How often for the target in force, and what the trainer has said about that
        # target itself, by status code: some report their own limit, or the power that
        # a gradient comes down to.
        self._overruled_times = 0
        self._echoes: dict[int, float | None] = {}
        # The control point handles one request at a time.
        self._lock = asyncio.Lock()
        self._pending: tuple[int, asyncio.Future[fc.ControlResponse]] | None = None
        self._lost = asyncio.Event()

    @property
    def ready(self) -> bool:
        """Connected, and the trainer has granted us control of something."""
        return self._in_control and self._can_do_anything

    @property
    def state(self) -> ControlState:
        if self._client is None:
            return "none"
        if not self._has_control_point or not self._can_do_anything:
            return "unsupported"
        if self._in_control:
            return "granted"
        return "asking" if self._problem is None else "blocked"

    @property
    def problem(self) -> str | None:
        """What keeps the trainer that is connected from doing all it might be asked
        to, for the rider."""
        match self.state:
            case "unsupported":
                return (
                    "This trainer only measures: it can't be controlled over the standard "
                    "Bluetooth service for trainers. Your ride works all the same, but hills "
                    "aren't felt. Use the trainer's own gears or resistance."
                )
            case "blocked":
                return self._problem
            case "granted" if self._never_answers:
                return "The trainer doesn't confirm what it is told, so whether it obeys is open."
        return None

    @property
    def _never_answers(self) -> bool:
        """It doesn't even answer the request that every connection starts with."""
        return self._unanswered[fc.OpCode.REQUEST_CONTROL] >= UNANSWERED_LIMIT

    @property
    def holds_power(self) -> bool:
        """Whether ERG is possible, as far as we know."""
        return self._can(fc.OpCode.SET_TARGET_POWER)

    @property
    def road(self) -> RoadFeel:
        """How the trainer renders a `Simulation`, as far as we know."""
        if self._can(fc.OpCode.SET_SIMULATION_PARAMETERS):
            return "gradient"
        if self._can(fc.OpCode.SET_TARGET_RESISTANCE):
            return "level"
        return "none"

    def _can(self, op_code: fc.OpCode) -> bool:
        if op_code in self._cannot:
            return False
        features = self._features
        if op_code == fc.OpCode.SET_TARGET_RESISTANCE:
            # Not without its range: a level says nothing by itself.
            return self._level_range is not None and (features is None or features.resistance)
        if features is None:
            return True  # we'll see
        return features.power if op_code == fc.OpCode.SET_TARGET_POWER else features.simulation

    @property
    def _can_do_anything(self) -> bool:
        return self.holds_power or self.road != "none"

    @property
    def power_range(self) -> fc.PowerRange | None:
        """The ERG targets the trainer says it can hold. None if it doesn't say."""
        return self._power_range

    def limited(self, watts: int) -> int:
        """What an ERG target of `watts` comes down to on this trainer."""
        return watts if self._power_range is None else self._power_range.clamp(watts)

    async def apply(self, target: Target) -> None:
        """Send `target` and wait until the trainer acknowledges it. On
        success it becomes `self.target`; on `TrainerControlError` the
        previous target stays."""
        if not self.ready:
            raise TrainerControlError("No controllable trainer is connected.")
        await self._send_target(target)
        self.target = target

    # ---- connection lifecycle (called by sensors.ble) ----------------------

    @asynccontextmanager
    async def session(self, client: BleakClient, address: str = "") -> AsyncIterator[None]:
        """Control the trainer behind `client` while the context is open."""
        if address != self._address:
            self._address = address
            self._sent = None
            self._holding = False
            self._unanswered.clear()
            self._pace_s = 0.0
            self._hasty_drops = 0
        self._client = client
        self._subscribed = False
        self._stopped = False
        self._problem = None
        self._has_control_point = True
        self._features = self._power_range = self._level_range = None
        self._cannot = set()
        self._two_byte_level = None
        self._steepest_pct, self._steepest_descent_pct = MAX_GRADE_PCT, -MAX_GRADE_PCT
        self._taken_pct = (0.0, 0.0)
        connected_at = asyncio.get_running_loop().time()
        task = asyncio.create_task(self._run(client), name="trainer-control")
        try:
            yield
        finally:
            try:
                # First, so that it can't send the old target after the flat road.
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                await self._let_go(client)
            finally:
                self._client = None
                if not client.is_connected:
                    self._note_drop(connected_at)
                if self._pending is not None and not self._pending[1].done():
                    self._pending[1].set_exception(
                        TrainerControlError("The trainer disconnected before answering.")
                    )

    def _note_drop(self, connected_at: float) -> None:
        now = asyncio.get_running_loop().time()
        if now - connected_at > SHORT_CONNECTION_S or now - self._written_at > HASTY_DROP_S:
            self._hasty_drops = 0
            return
        self._hasty_drops += 1
        if self._hasty_drops >= 2:
            self._pace_s = min(max(2 * self._pace_s, SLOW_PACE_S), MAX_PACE_S)
            log.warning("trainer_drops_when_written_to", seconds_between_writes=self._pace_s)

    async def _let_go(self, client: BleakClient) -> None:
        """Don't leave whoever rides next with a climb or an ERG target that
        nobody is there to change. Tried even if the trainer has just stopped
        answering: it may still listen."""
        flat = Simulation(0.0)
        if not self._subscribed or not client.is_connected or self._sent in (None, flat):
            return
        try:
            async with asyncio.timeout(CLOSE_TIMEOUT_S + self._pace_s):
                while True:
                    try:
                        await self._send_target(flat)
                        break
                    except TrainerRefusedError:
                        raise
                    except TrainerControlError as e:
                        # It may still be busy with the request that we just gave up.
                        if not client.is_connected:
                            raise
                        log.info("trainer_release_failed", error=str(e))
                        await asyncio.sleep(SECOND_TRY_S / 2)
        except (TimeoutError, TrainerControlError) as e:
            log.warning("trainer_not_released", error=str(e) or "timed out")
        finally:
            self.applied = None

    async def _run(self, client: BleakClient) -> None:
        loop = asyncio.get_running_loop()
        first = True
        pause = 0.0
        try:
            if gatt.find(client, fc.CONTROL_POINT_UUID) is None:
                self._has_control_point = False
                log.warning("trainer_control_unsupported", reason="no FTMS control point")
                return
            while True:
                self._lost.clear()
                acquired_at = None
                try:
                    if not self._subscribed:
                        await self._subscribe(client)
                        self._subscribed = True
                        await self._read_capabilities(client)
                        if not self._can_do_anything:
                            log.warning("trainer_control_unsupported", reason="nothing to set")
                            return
                    timeout_s = SETUP_TIMEOUT_S if first else RESPONSE_TIMEOUT_S
                    first = False
                    await self._take_control(timeout_s)
                    acquired_at = loop.time()
                    self._problem = None
                    await self._lost.wait()
                except TrainerControlError as e:
                    log.warning("trainer_control_failed", error=str(e))
                    self._problem = str(e)
                except Exception:
                    # Likely bleak's, in the middle of something going wrong.
                    log.exception("trainer_control_crashed")
                self._release()
                if acquired_at is not None and loop.time() - acquired_at > RETRY_MAX_S:
                    pause = 0.0  # it worked for a while, so this is a new problem
                log.info("trainer_control_retry_in", seconds=pause)
                await asyncio.sleep(pause)
                pause = min(max(2 * pause, RETRY_INITIAL_S), RETRY_MAX_S)
        except Exception:
            log.exception("trainer_control_crashed")
        finally:
            self._release()

    def _release(self) -> None:
        self._in_control = False
        self.applied = None
        self._acknowledged = None

    async def _subscribe(self, client: BleakClient) -> None:
        """Without indications the trainer rejects every write (4.16.3)."""
        loop = asyncio.get_running_loop()

        # Some bleak backends call back from another thread.
        def on_indication(_char: object, raw: bytearray) -> None:
            loop.call_soon_threadsafe(self._on_indication, bytes(raw))

        try:
            async with asyncio.timeout(SETUP_TIMEOUT_S):
                char = gatt.find(client, fc.CONTROL_POINT_UUID)
                await client.start_notify(char, on_indication)
        except Exception as e:
            # On macOS a failed attempt has to be undone before the next one.
            with suppress(Exception):
                async with asyncio.timeout(RESPONSE_TIMEOUT_S):
                    await client.stop_notify(gatt.find(client, fc.CONTROL_POINT_UUID))
            raise TrainerControlError(
                f"Subscribing to the control point failed: {e or type(e).__name__}"
            ) from e

    async def _read_capabilities(self, client: BleakClient) -> None:
        loop = asyncio.get_running_loop()

        def on_status(_char: object, raw: bytearray) -> None:
            loop.call_soon_threadsafe(self._on_status, bytes(raw))

        # All of this is optional: budget trainers omit or garble it. In doubt we
        # just ask, and let the trainer refuse. But one that says it has nothing to
        # set is believed: there is a bike that freezes when asked for control.
        self._features = self._power_range = self._level_range = None
        info: dict[str, str | None] = {}
        try:
            async with asyncio.timeout(OPTIONAL_TIMEOUT_S):
                try:
                    await client.start_notify(fc.STATUS_UUID, on_status)
                except Exception as e:
                    log.info("trainer_status_unavailable", error=str(e) or type(e).__name__)
                self._features = await self._read(client, fc.FEATURE_UUID, fc.parse_features)
                if self._features is None or self._features.power:
                    self._power_range = await self._read(
                        client, fc.SUPPORTED_POWER_RANGE_UUID, fc.parse_power_range
                    )
                if self.road == "none" or self._features is None:
                    self._level_range = await self._read(
                        client, fc.SUPPORTED_RESISTANCE_RANGE_UUID, fc.parse_resistance_range
                    )
                for name, uuid in device_info.CHARACTERISTICS.items():
                    info[name] = await self._read(client, uuid, device_info.parse)
        except TimeoutError:
            log.warning("trainer_capabilities_timed_out", seconds=OPTIONAL_TIMEOUT_S)
        self.info = TrainerInfo(
            model=info.get("model"), firmware=info.get("firmware") or info.get("software")
        )
        log.info(
            "trainer_capabilities",
            features=self._features,
            power_range=self._power_range,
            level_range=self._level_range,
            road=self.road,
            **info,
        )

    async def _read(self, client: BleakClient, uuid: str, parse: Callable[[bytes], T]) -> T | None:
        try:
            return parse(bytes(await client.read_gatt_char(uuid)))
        except Exception as e:  # whatever it is, we can do without the answer
            log.info("trainer_capability_unknown", characteristic=uuid, error=repr(e))
            return None

    async def _take_control(self, timeout_s: float) -> None:
        response = await self._request(fc.request_control(), timeout_s=timeout_s)
        if not response.ok:
            raise TrainerRefusedError(
                "The trainer doesn't let FreeWheel control it; most likely another app does. "
                "Close all others that use it, also on your phone. It still measures. "
                f"(It answered: {response.result_name}.)"
            )
        # Some trainers ignore targets until started; others answer "operation
        # failed" because they already are, or nothing at all. None of these
        # changes what we do.
        try:
            start = (await self._request(fc.start_or_resume())).result_name
        except TrainerControlError as e:
            log.warning("trainer_start_failed", error=str(e))
            start = "no answer"
        log.info("trainer_control_acquired", start=start)

        if self.target is not None:
            try:
                await self._send_target(self.target)
            except TrainerRefusedError as e:
                log.warning("trainer_target_refused", error=str(e))
        if not self._lost.is_set():
            self._in_control = True

    def _on_status(self, raw: bytes) -> None:
        try:
            status = fc.parse_status(raw)
        except ValueError as e:
            log.info("trainer_status_malformed", error=str(e), raw=raw.hex())
            return
        since_ours = asyncio.get_running_loop().time() - self._written_at
        ours = self._pending is not None or since_ours < ECHO_S
        match status.code:
            case fc.StatusCode.CONTROL_LOST:
                log.warning("trainer_control_lost")
                self._lose_control()
            case fc.StatusCode.RESET if not ours:
                log.warning("trainer_was_reset")
                self._lose_control()
            case fc.StatusCode.STOPPED_OR_PAUSED_BY_USER:
                # Trainers say this also when the pedals have stopped, so there is
                # nothing to do before there is something new to tell it.
                log.info("trainer_stopped")
                self._stopped = True
            case fc.StatusCode.STARTED_BY_USER if self._stopped:
                self._stopped = False
                self._forget_applied()
            case code if code in _TARGET_CHANGED and self._in_control:
                if ours:
                    self._echoes.setdefault(code, status.value)
                    if code == fc.StatusCode.TARGET_POWER_CHANGED:
                        # Believed whatever it says. If it isn't what was sent, this tells.
                        log.info("trainer_echoed_power", watts=status.value)
                elif not self._is_ours(status):
                    self._overruled(status)

    def _is_ours(self, status: fc.StatusMessage) -> bool:
        """Roughly: trainers round."""
        if status.value is None or self._acknowledged is None:
            return True
        op_code = self._acknowledged[0]
        about_power = status.code == fc.StatusCode.TARGET_POWER_CHANGED
        if status.code in self._echoes:
            other_kind = about_power != (op_code == fc.OpCode.SET_TARGET_POWER)
            if other_kind or status.value == self._echoes[status.code]:
                return True
        if about_power:
            sent_w = int.from_bytes(self._acknowledged[1:3], "little", signed=True)
            return op_code == fc.OpCode.SET_TARGET_POWER and abs(status.value - sent_w) <= 10
        sent_pct = int.from_bytes(self._acknowledged[3:5], "little", signed=True) / 100
        return (
            op_code == fc.OpCode.SET_SIMULATION_PARAMETERS and abs(status.value - sent_pct) <= 0.5
        )

    def _overruled(self, status: fc.StatusMessage) -> None:
        now = asyncio.get_running_loop().time()
        if now - self._overruled_at < OVERRULE_S or self._overruled_times >= OVERRULE_LIMIT:
            return
        self._overruled_at = now
        self._overruled_times += 1
        log.warning("trainer_changed_by_something_else", value=status.value, ours=self.applied)
        self._forget_applied()
        if self.on_overruled is not None:
            self.on_overruled()

    def _forget_applied(self) -> None:
        """Whoever sets targets then sends the current one again."""
        self.applied = None
        self._acknowledged = None

    def _lose_control(self) -> None:
        """`_run` then takes it back."""
        self._in_control = False
        self._lost.set()

    # ---- targets -------------------------------------------------------------

    async def _send_target(self, target: Target) -> None:
        if isinstance(target, TargetPower):
            await self._send_power(target)
        else:
            await self._send_road(target)
        self.applied = target

    async def _send_power(self, target: TargetPower) -> None:
        if not self.holds_power:
            raise TrainerRefusedError("This trainer can't hold a power.")
        watts = self.limited(target.watts)
        if watts != target.watts:
            log.warning("erg_watts_clamped", requested=target.watts, sent=watts)
        self._holding = True
        response = await self._put(target, fc.set_target_power(watts))
        if response.result_code == fc.ResultCode.OP_CODE_NOT_SUPPORTED:
            self._learn_cannot(fc.OpCode.SET_TARGET_POWER)
            raise TrainerRefusedError(f"This trainer can't hold a power: {response.result_name}.")
        if not response.ok:
            raise TrainerRefusedError(f"The trainer refused {watts} W: {response.result_name}.")

    async def _send_road(self, target: Simulation) -> None:
        if not isfinite(target.gradient_pct):
            # min/max would turn NaN into the steepest climb we allow.
            raise TrainerRefusedError(f"Not a gradient: {target.gradient_pct}.")
        while True:
            match self.road:
                case "gradient":
                    op_code = fc.OpCode.SET_SIMULATION_PARAMETERS
                    response = await self._send_gradient(target)
                case "level":
                    op_code = fc.OpCode.SET_TARGET_RESISTANCE
                    response = await self._send_level(target)
                case _:
                    await self._leave_alone(target)
                    return
            if response.ok:
                self._holding = False
                return
            if response.result_code != fc.ResultCode.OP_CODE_NOT_SUPPORTED:
                raise TrainerRefusedError(f"Trainer refused {target}: {response.result_name}.")
            self._learn_cannot(op_code)  # and try the next best

    async def _send_gradient(self, target: Simulation) -> fc.ControlResponse:
        asked = target.gradient_pct
        pct = max(self._steepest_descent_pct, min(self._steepest_pct, asked))
        response = await self._put(target, _gradient(pct))
        if response.ok:
            down, up = self._taken_pct
            self._taken_pct = (min(down, pct), max(up, pct))
        if response.result_code != fc.ResultCode.INVALID_PARAMETER:
            return response
        if pct == 0:
            return response
        # It has a limit it doesn't tell, but no lower than what it has taken before:
        # going below that would be felt as a sudden drop.
        sign = 1 if pct > 0 else -1
        taken = abs(self._taken_pct[pct > 0])
        sizes = {size for size in (*_GENTLER_PCT, taken) if taken <= size < abs(pct)}
        for gentler in (sign * size for size in sorted(sizes, reverse=True)):
            response = await self._put(target, _gradient(gentler))
            if response.ok:
                log.warning("trainer_gradient_limit_found", asked=pct, limit=gentler)
                if sign > 0:
                    self._steepest_pct = gentler
                else:
                    self._steepest_descent_pct = gentler
            if response.result_code != fc.ResultCode.INVALID_PARAMETER:
                return response
        # Not even a flat road. Asking again at every change would be a flood.
        return fc.ControlResponse(response.request_op_code, fc.ResultCode.OP_CODE_NOT_SUPPORTED)

    async def _send_level(self, target: Simulation) -> fc.ControlResponse:
        level = self._level_range.at(LEVEL_WHEN_FLAT + LEVEL_PER_PCT * target.gradient_pct)
        known = self._two_byte_level
        if known is not None:
            return await self._put(target, fc.set_target_resistance(level, two_bytes=known))
        # The usual format first, if the level fits into it.
        for two_bytes in (False, True) if 0 <= level <= 0xFF else (True,):
            response = await self._put(target, fc.set_target_resistance(level, two_bytes=two_bytes))
            if response.ok and self._level_range.maximum <= 0xFF:
                self._two_byte_level = two_bytes
            if response.result_code != fc.ResultCode.INVALID_PARAMETER:
                break
        return response

    async def _leave_alone(self, target: Simulation) -> None:
        """For a trainer that can hold a power and nothing else: end that. Without a
        target it goes back to a resistance of its own, which rises with speed.
        Holding a power instead of a road would be worse than nothing: it would be
        the same at any effort, and the road would decide how hard the rider goes."""
        if not self._holding:
            return
        response = await self._put(target, fc.reset())
        if response.ok:
            self._holding = False
            # Resetting gives up control ([FTMS] 4.16.2.2).
            await self._put(target, fc.request_control())
            await self._put(target, fc.start_or_resume())
            return
        log.warning("trainer_reset_refused", answer=response.result_name)
        response = await self._put(target, fc.set_target_power(self.limited(0)))
        if response.ok:
            self._holding = False

    def _learn_cannot(self, op_code: fc.OpCode) -> None:
        log.warning("trainer_cannot", request=op_code.name.lower())
        self._cannot.add(op_code)

    # ---- control-point requests ---------------------------------------------

    async def _put(self, target: Target, request: bytes) -> fc.ControlResponse:
        """Send a request that is part of `target`, unless it is in force already."""
        if request == self._acknowledged:
            return fc.ControlResponse(request[0], fc.ResultCode.SUCCESS)
        if target != self._sent:
            self._overruled_times = 0
        self._sent = target
        self._acknowledged = None
        self._echoes.clear()
        try:
            if self._stopped:
                self._stopped = False
                with suppress(_NoAnswerError):  # some never answer this one
                    await self._request(fc.start_or_resume())
            response = await self._exchange(request)
            if response.result_code == fc.ResultCode.OPERATION_FAILED:
                await asyncio.sleep(SECOND_TRY_S)
                response = await self._exchange(request)
        except TrainerControlError:
            self._lose_control()
            raise
        if response.ok:
            self._acknowledged = request
            log.info("trainer_target_applied", target=target, raw=request.hex())
        return response

    async def _exchange(self, request: bytes) -> fc.ControlResponse:
        """`_request`, taking control back first if the trainer says it's gone."""
        response = await self._request(request)
        if response.result_code == fc.ResultCode.CONTROL_NOT_PERMITTED:
            # Control was taken from us without a status notification.
            if (await self._request(fc.request_control())).ok:
                response = await self._request(request)
            if response.result_code == fc.ResultCode.CONTROL_NOT_PERMITTED:
                # Not about this target, so it isn't a refusal of it.
                raise TrainerControlError("The trainer doesn't let FreeWheel control it.")
        return response

    async def _request(
        self, request: bytes, *, timeout_s: float | None = None
    ) -> fc.ControlResponse:
        """Write one request and wait for its indication."""
        async with self._lock:
            client = self._client
            if client is None:
                raise TrainerControlError("The trainer disconnected.")
            loop = asyncio.get_running_loop()
            await asyncio.sleep(max(0.0, self._written_at + self._pace_s - loop.time()))
            # Registered before the write: the indication can overtake the
            # write's own completion.
            future = loop.create_future()
            op_code = request[0]
            self._pending = (op_code, future)
            arrived = False
            if self._never_answers:
                timeout_s = RESPONSE_TIMEOUT_S / 3  # hardly worth waiting for
            try:
                async with asyncio.timeout(timeout_s or RESPONSE_TIMEOUT_S):
                    self._written_at = loop.time()
                    char = gatt.find(client, fc.CONTROL_POINT_UUID)
                    try:
                        await client.write_gatt_char(char, request, response=True)
                    except BleakError as e:
                        if not client.is_connected:
                            raise
                        log.info("trainer_write_failed", error=str(e), request=request.hex())
                        await asyncio.sleep(SECOND_TRY_S)
                        await client.write_gatt_char(char, request, response=True)
                    arrived = True
                    response = await future
            except _BLE_ERRORS as e:
                if not arrived or not isinstance(e, TimeoutError):
                    reason = (
                        "did not answer" if isinstance(e, TimeoutError) else f"write failed: {e}"
                    )
                    raise TrainerControlError(f"Trainer {reason} (request {request.hex()}).") from e
                self._unanswered[op_code] += 1
                if self._unanswered[op_code] < UNANSWERED_LIMIT and not self._never_answers:
                    raise _NoAnswerError(
                        f"Trainer did not answer (request {request.hex()})."
                    ) from e
                if self._unanswered[op_code] == UNANSWERED_LIMIT:
                    log.warning("trainer_never_answers", request=request.hex())
                return fc.ControlResponse(op_code, fc.ResultCode.SUCCESS)
            finally:
                self._pending = None
            self._unanswered[op_code] = 0
            return response

    def _on_indication(self, raw: bytes) -> None:
        try:
            response = fc.parse_response(raw, self._pending and self._pending[0])
        except ValueError as e:
            log.warning("trainer_response_malformed", error=str(e), raw=raw.hex())
            return
        if self._pending is None or response.request_op_code != self._pending[0]:
            log.warning("trainer_response_unexpected", raw=raw.hex())
            return
        if not self._pending[1].done():
            self._pending[1].set_result(response)


def _gradient(pct: float) -> bytes:
    return fc.set_simulation_parameters(grade_pct=pct, wind_speed_mps=0.0, crr=_CRR, cw=_CW)
