"""Decides what the trainer should be doing, and keeps it doing that.

Two modes, and the last `control.set_resistance` wins:

    sim   the trainer follows `FusedState.gradient_pct`, wherever that comes
          from, as it feels in the virtual gear the rider is in
          (`physics.gears`). This is the mode at startup.
    erg   the trainer holds a power. The gradient keeps changing in the state
          and in telemetry, but isn't sent until a client asks for sim again.

A workout (`hold_for_workout`) goes before both: while it has a target, that is
what the trainer holds, and when it has none the mode from before applies.
Nobody waits for an answer to it as a client does, so it is kept like the
gradient: a trainer that comes back gets the target that is due by then.

All of that is for riding. While no ride is on, the trainer is flat, in the
neutral gear and out of ERG, whatever the road or a client says: nobody should
have to spin down, or get on, against a climb. A paused ride keeps its mode,
target and gear, but the trainer is flat until it goes on.

Shifting (`control.shift`) means "harder" or "easier" in both. In ERG a gear
would do nothing, since the trainer holds the power whatever the gear, so a
shift moves the target by `ERG_STEP_W` instead, and the gear stays.

`TrainerDriver.run` is the only thing that sends targets, one at a time. The
road is followed at most every `PERIOD_S`; what the rider asks for is sent at
once, though at most every `MIN_PERIOD_S`. Requests just record what is wanted,
so any number of them between two rounds collapse into the latest.

What the trainer that is connected can't do is left out: `sensors.control` says how
it renders a road, if at all, and whether it holds a power. Without a road there are
no gears either; without a power, ERG is refused with the reason and a workout's
targets are the rider's to hold. While none is connected, everything is kept as if it
could do it all.

An ERG request only takes effect once the trainer acknowledges it. If it
doesn't, the requesting client is told why and the previous mode stays.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import structlog

from bridge.messages import TrainerStateData
from bridge.session import SessionState
from bridge.state import FusedState
from physics.gears import Drivetrain, geared_gradient
from sensors.control import (
    Simulation,
    Target,
    TargetPower,
    TrainerControl,
    TrainerControlError,
    TrainerRefusedError,
)

log = structlog.get_logger(__name__)

PERIOD_S = 0.5

# After a shift. A rider notices a gear that takes half a second to engage;
# holding a shifter down must still not flood the trainer.
MIN_PERIOD_S = 0.15

ERG_STEP_W = 5

# What `toggle_mode` starts ERG with if there hasn't been a target yet.
DEFAULT_ERG_W = 150

# The highest target the protocol accepts.
_MAX_ERG_W = 2000

# A gradient closer than this to the one the trainer has isn't worth a write:
# 0.1 % is under 1 N for an 85 kg rider and bike.
GRADIENT_STEP_PCT = 0.1

NO_RIDE = "ERG needs a ride. Start one first."

NO_GEARS = (
    "This trainer can hold a power but not simulate a road, so gears change nothing. "
    "Use ERG, or the trainer's own gears."
)

# When nobody is riding.
_FLAT = Simulation(0.0)


@dataclass(eq=False)  # compared by identity: is this still the latest request?
class _ErgRequest:
    target: TargetPower
    on_error: Callable[[str], Awaitable[None]]


class TrainerDriver:
    def __init__(
        self,
        state: FusedState,
        control: TrainerControl,
        drivetrain: Drivetrain | None = None,
        *,
        ride: Callable[[], SessionState],
    ) -> None:
        self._state = state
        # Asked every round rather than told, so that no way of ending or
        # pausing a ride can leave the trainer on a climb.
        self._ride = ride
        self._control = control
        self._gears = drivetrain or Drivetrain()
        self._gear = self._gears.neutral_gear
        self._difficulty = 1.0
        self._last_erg_w = DEFAULT_ERG_W
        self._wake = asyncio.Event()
        self._erg: TargetPower | None = None  # None: simulation mode
        self._request: _ErgRequest | None = None
        # Don't repeat a request the trainer has already said no to.
        self._refused: Target | None = None
        self._workout: TargetPower | None = None
        self._workout_refused: TargetPower | None = None
        self._refusal_reported = False
        self._notes: list[tuple[Callable[[str], Awaitable[None]], str]] = []
        self._on_workout_refused: Callable[[str], None] | None = None

    # ---- what a workout asks for ---------------------------------------------

    @property
    def _feels_road(self) -> bool:
        return not self._control.ready or self._control.road != "none"

    @property
    def _holds_targets(self) -> bool:
        return not self._control.ready or self._control.holds_power

    def hold_for_workout(
        self, watts: int | None, on_refused: Callable[[str], None] | None = None
    ) -> None:
        """Hold `watts`, or with None whatever would be without a workout. May be
        called as often as you like. If the trainer says no, it follows the road
        until there is another target, and `on_refused` gets the reason, once a
        ride."""
        target = None if watts is None else TargetPower(watts)
        self._on_workout_refused = on_refused
        if target != self._workout:
            self._workout = target
            # Also a target that was refused before is tried again.
            self._refused = self._workout_refused = None
            self._wake.set()

    def limited(self, watts: int | None) -> int | None:
        """What a target comes down to on the trainer that is connected."""
        return None if watts is None else self._control.limited(watts)

    # ---- what clients ask for ------------------------------------------------

    def request_erg(self, watts: int, on_error: Callable[[str], Awaitable[None]]) -> None:
        """Hold `watts`. `on_error` gets the reason if that doesn't happen —
        unless a newer request has replaced this one, or the ride has ended, by
        then."""
        self._request = _ErgRequest(TargetPower(watts), on_error)
        self._wake.set()

    def follow_gradient(self) -> None:
        """Leave ERG mode, if in it."""
        self._request = None
        self._erg = None
        self._wake.set()

    def shift(self, steps: int, on_error: Callable[[str], Awaitable[None]]) -> None:
        """Make it `steps` harder, or easier if negative. Stops at the last
        gear or at the trainer's limit. Only ERG can fail. Without a ride there
        is nothing to shift."""
        if self._ride() == "not_started":
            return
        target = self._request.target if self._request is not None else self._erg
        if target is None:
            if self._feels_road:
                self.shift_gear(steps)
            elif self._ride() == "riding":
                self._tell_later(on_error, NO_GEARS)
            return
        # From what the trainer really holds: a target far beyond its limit
        # would otherwise take many shifts to come back into reach.
        watts = self._control.limited(target.watts) + steps * ERG_STEP_W
        watts = self._control.limited(max(0, min(_MAX_ERG_W, watts)))
        if watts != target.watts:
            self.request_erg(watts, on_error)

    @property
    def gear(self) -> int:
        return self._gear

    def shift_gear(self, steps: int) -> None:
        """Like `shift`, but leaves an ERG target alone, also one that is on its
        way to the trainer."""
        if self._held_power is None and self._request is None and self._feels_road:
            self._gear = self._gears.clamp(self._gear + steps)
            self._wake.set()

    def _tell_later(self, tell: Callable[[str], Awaitable[None]], message: str) -> None:
        """Clients are told by the loop, which may wait for one."""
        self._notes.append((tell, message))
        self._wake.set()

    def toggle_mode(self, on_error: Callable[[str], Awaitable[None]]) -> None:
        """ERG at the latest target, or back to the road. Does nothing without
        a ride."""
        if self._ride() == "not_started":
            return
        if self._erg is not None or self._request is not None:
            self.follow_gradient()
        else:
            self.request_erg(self._last_erg_w, on_error)

    def ride_started(self) -> None:
        """Every ride starts in the neutral gear, whatever the last one ended in."""
        self._gear = self._gears.neutral_gear
        self._refusal_reported = False
        self._wake.set()

    def ride_paused_or_resumed(self) -> None:
        self._wake.set()

    def ride_finished(self) -> None:
        """Nothing of it is left for the next one, except which ERG target
        `toggle_mode` begins with."""
        self._gear = self._gears.neutral_gear
        self.hold_for_workout(None)
        self.follow_gradient()

    def set_difficulty(self, pct: int) -> None:
        """How much of a course's gradient is felt. It is still ridden as it is:
        speed and recording know nothing of this."""
        self._difficulty = pct / 100
        self._wake.set()

    @property
    def holds_power(self) -> bool:
        """ERG or a workout's target, rather than the road."""
        return self._held_power is not None

    @property
    def follows_ride(self) -> bool:
        """Whether the road, the gear and the ERG target are felt right now."""
        return self._ride() == "riding"

    # ---- what clients are told -----------------------------------------------

    def snapshot(self) -> TrainerStateData:
        """The mode in force: a request the trainer hasn't answered isn't.
        In a paused ride, the one it goes on with."""
        limits = self._control.power_range
        erg = self._held_power
        return TrainerStateData(
            controllable=self._control.ready,
            mode="sim" if erg is None else "erg",
            erg_watts=erg and erg.watts,
            erg_applied_watts=erg and self._control.limited(erg.watts),
            erg_min_watts=limits and limits.minimum_w,
            erg_max_watts=limits and limits.maximum_w,
            gear=self._gear,
            gear_count=self._gears.count,
            gear_ratio=round(self._gears.ratios[self._gear - 1], 2),
            model=self._control.info.model if self._control.ready else None,
            firmware=self._control.info.firmware if self._control.ready else None,
            control=self._control.state,
            road=self._control.road if self._control.ready else None,
            holds_power=self._control.holds_power if self._control.ready else None,
            problem=self._control.problem,
        )

    # ---- the loop ------------------------------------------------------------

    async def run(self) -> None:
        while True:
            try:
                await self._step()
            except Exception:
                # Nothing would restart this loop, and resistance would freeze.
                log.exception("trainer_driver_failed")
            pause = min(MIN_PERIOD_S, PERIOD_S)
            await asyncio.sleep(pause)
            try:
                async with asyncio.timeout(PERIOD_S - pause):
                    await self._wake.wait()
            except TimeoutError:
                pass

    async def _step(self) -> None:
        self._wake.clear()
        while self._notes:
            tell, message = self._notes.pop(0)
            await tell(message)
        if self._workout is not None and self.follows_ride and not self._holds_targets:
            self._report_workout_refused("It can't hold a power.")
        if self._request is not None:
            if self.follows_ride:
                await self._try_erg(self._request)
                return
            await self._answer_without_trying(self._request)

        if self.follows_ride:
            wanted = self._held_power or Simulation(self._felt_gradient_pct())
        else:
            wanted = _FLAT
        if isinstance(wanted, Simulation) and not self._feels_road:
            wanted = _FLAT  # all the same to it
        if not self._control.ready:
            # Picked up as soon as the trainer is (back) under control.
            self._control.target = wanted
            self._refused = self._workout_refused = None
            return
        if _same(wanted, self._control.applied) or _same(wanted, self._refused):
            return
        try:
            await self._control.apply(wanted)
            self._refused = None
        except TrainerRefusedError as e:
            log.warning("trainer_target_refused", error=str(e))
            self._refused = wanted
            if wanted is self._workout:
                self._workout_refused = self._workout
                self._wake.set()
                self._report_workout_refused(str(e))
            elif wanted is self._erg:
                # Accepted in a pause, or by another trainer. Holding on to it
                # would leave this one without any resistance of ours.
                self._erg = None
                self._wake.set()
        except TrainerControlError as e:
            log.warning("trainer_target_failed", error=str(e))

    def _report_workout_refused(self, reason: str) -> None:
        if self._on_workout_refused is not None and not self._refusal_reported:
            self._refusal_reported = True
            self._on_workout_refused(reason)

    @property
    def _held_power(self) -> TargetPower | None:
        """None: simulation mode."""
        if not self._holds_targets:
            return None
        if self._workout is not None and self._workout != self._workout_refused:
            return self._workout
        return self._erg

    def _felt_gradient_pct(self) -> float:
        relative = self._gears.relative(self._gear)
        gradient_pct = self._state.gradient_pct
        if self._state.route is not None:  # in a free ride the rider has set it themselves
            gradient_pct *= self._difficulty
        return geared_gradient(gradient_pct, relative, self._state.ride_params)

    async def _answer_without_trying(self, request: _ErgRequest) -> None:
        """Nobody is riding, so the trainer stays flat. In a pause the target
        is kept for when the ride goes on."""
        self._request = None
        if self._ride() == "not_started":
            await request.on_error(NO_RIDE)
        elif not self._control.ready:
            await request.on_error("No controllable trainer is connected.")
        elif not self._control.holds_power:
            await request.on_error("This trainer can't hold a power.")
        else:
            self._erg = request.target
            self._last_erg_w = request.target.watts

    async def _try_erg(self, request: _ErgRequest) -> None:
        error: str | None = None
        try:
            await self._control.apply(request.target)
        except TrainerControlError as e:
            error = str(e)

        if self._request is not request:
            return  # superseded while we waited for the trainer
        self._request = None
        if error is None:
            self._erg = request.target
            self._last_erg_w = request.target.watts
        else:
            log.warning("erg_failed", target=request.target, error=error)
            await request.on_error(error)


def _same(wanted: Target, other: Target | None) -> bool:
    if isinstance(wanted, Simulation) and isinstance(other, Simulation):
        # Whole hundredths, the wire resolution: 4.6 - 4.5 is 0.0999… in floats.
        step = round(GRADIENT_STEP_PCT * 100)
        return abs(round(wanted.gradient_pct * 100) - round(other.gradient_pct * 100)) < step
    return wanted == other
