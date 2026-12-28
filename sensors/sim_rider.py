"""The simulated rider and the smart trainer under them, as pure code: no
asyncio, no clock. The caller says how much time has passed and gets the
readings that fell due. `sensors.sim` plays this in real time and puts it behind
the interface of a Bluetooth trainer.

Who decides what:

    SimulatedTrainer  what the pedals feel like: a flywheel on the slope the
                      trainer was told to simulate, or an ERG target
    SimulatedRider    how hard to push, when to coast, when to shift
    Road              what the rider sees while riding, and the shifter

The rider has a mood that comes from the seed: a warm-up, then steady riding
broken up by surges and coasting. The road bends it. Climbs are worth more
effort, as long as the legs are fresh; descents and high speed less, down to
nothing.

In simulation mode the rider chooses the *power*. Cadence is the outcome: the
flywheel speeds up or slows down until its resistance eats that power, and the
legs turn with it. If they end up too slow or too fast for comfort, the rider
shifts, which changes the gradient the trainer is told to simulate. In ERG it
is the other way round: the trainer sets the power, the rider the cadence.
"""

from __future__ import annotations

import dataclasses
import math
import random
from collections.abc import Callable
from typing import Literal, NamedTuple, Protocol

from physics import RideParams, advance
from physics.gears import NEUTRAL_RATIO, Drivetrain, geared_gradient
from sensors.profiles.ftms import IndoorBikeReading
from sensors.profiles.hr import HeartRateReading

TRAINER_ADDRESS = "simulated-trainer"
HR_ADDRESS = "simulated-hr"

# The trainer notifies on every tick (4 Hz), the strap on every fourth (1 Hz).
TICK_S = 0.25
_TICKS_PER_HR_READING = 4

DEFAULT_WARMUP_S = 60.0
_WARMUP_START_W = 90.0

# (min, max) ranges that each new phase is drawn from.
_STEADY_W = (185.0, 215.0)
_STEADY_S = (30.0, 75.0)
_SURGE_W = (270.0, 340.0)
_SURGE_S = (10.0, 25.0)
_COAST_S = (4.0, 9.0)

# First-order time constants: how sluggishly each value follows its target.
_LEGS_TAU_S = 1.5
_STOP_TAU_S = 0.4  # legs that stop pedalling, or catch up with the flywheel
_HEART_TAU_S = 45.0

# --- effort ---
# From this gradient on it is a hill: no coasting, whatever the mood.
_HILL_PCT = 1.0
# Extra effort per percent of climb with fresh legs, and the most it gets to.
_CLIMB_BONUS_PER_PCT = 0.04
_MAX_CLIMB_BONUS = 0.6
# How much of the bonus is left when the legs are empty.
_TIRED_BONUS = 0.1
_MAX_EFFORT_W = 420.0
# What the rider can hold for an hour. Above it they use up a reserve, below
# it they get it back.
_THRESHOLD_W = 235.0
_RESERVE_J = 18_000.0
# Downhill, effort fades by this much per percent.
_DESCENT_EASE_PER_PCT = 0.1
# Off the hills it also fades between these speeds: too fast to be worth it.
_FAST_MPS = (40 / 3.6, 54 / 3.6)
# Pushing less than the first isn't pedalling; it takes the second to start again.
_STOP_BELOW_W = 50.0
_START_ABOVE_W = 80.0

# --- cadence ---
# Outside of the wide band the rider shifts, until inside the narrow one.
_COMFORT_RPM = (70.0, 98.0)
_IDEAL_RPM = (79.0, 91.0)
_ERG_RPM = 88.0
# Legs that turn faster than this push less and less, down to nothing.
_SPIN_RPM = (105.0, 122.0)
# The hardest the rider can push, as torque on the cranks. Below the cadence
# they stand on the pedals and heave.
_MAX_TORQUE_NM = 75.0
_HEAVE_RPM = 20.0
_CLICK_S = 0.5
# Below this cadence they click as fast as they can.
_HURRY_RPM = 55.0
# After somebody else has changed the gear, the rider makes do with it for this
# long, unless it all but stops them.
_LEAVE_GEAR_S = 30.0
_BOGGED_DOWN_RPM = 30.0
# On a fast descent the gear is kept ready for this effort.
_ROLLING_W = 100.0

_ERG_TAU_S = 1.2
MIN_ERG_W = 0
MAX_ERG_W = 800

# The trainer simulates an average rider's weight and air resistance whoever is
# on it. It can't know better.
_TRAINER_PARAMS = RideParams()
# Metres the flywheel's imaginary bike covers per turn of the cranks. It is
# always in the neutral gear; the others exist only in the gradient it is sent.
_WHEEL_M = 2.1
_METRES_PER_TURN = NEUTRAL_RATIO * _WHEEL_M
# How many times less there is to set in motion than on the road, where the
# whole rider has momentum. Left alone, it keeps rolling as long as a bike.
_FLYWHEEL_LIGHTNESS = 5.0

_Phase = Literal["warmup", "steady", "surge", "coast"]


class RoadView(NamedTuple):
    """What the rider can see."""

    gradient_pct: float
    speed_mps: float
    gear: int
    distance_m: float


class Road(Protocol):
    def look(self) -> RoadView: ...

    def shift(self, steps: int) -> None:
        """Press the shifter. The gear in the next `look` tells if it worked."""


def _approach(value: float, target: float, tau_s: float) -> float:
    """One tick of a first-order lag."""
    return target + (value - target) * math.exp(-TICK_S / tau_s)


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _fade(value: float, start: float, end: float) -> float:
    """1 up to `start`, 0 from `end` on, a straight line in between."""
    return _clamp((end - value) / (end - start), 0.0, 1.0)


def _settled_bpm(power_w: float) -> float:
    """Heart rate the rider would settle at if they held `power_w` forever. Even
    a long descent on the bike isn't a rest on the sofa."""
    return max(88.0, min(188.0, 62.0 + 0.38 * power_w))


class _Wobble:
    """Noise that wanders around 0 instead of jumping to a new value each tick."""

    _KEEP = 0.8

    def __init__(self, rng: random.Random, sigma: float) -> None:
        self._rng = rng
        self._step_sigma = sigma * math.sqrt(1 - self._KEEP**2)
        self._value = 0.0

    def next(self) -> float:
        self._value = self._KEEP * self._value + self._rng.gauss(0.0, self._step_sigma)
        return self._value


class SimulatedTrainer:
    """Resists as it was told to last. Starts out flat and on its own."""

    def __init__(self) -> None:
        # Somebody has taken control, so shifting has an effect.
        self.controlled = False
        self.gradient_pct = 0.0
        self.erg_watts: int | None = None  # None: simulation mode
        self._flywheel_mps = 0.0

    def release(self) -> None:
        """The connection has ended."""
        self.controlled = False
        self.gradient_pct = 0.0
        self.erg_watts = None

    @property
    def speed_mps(self) -> float:
        """The flywheel's speed: what a trainer reports, for what it's worth."""
        return self._flywheel_mps

    @property
    def flywheel_rpm(self) -> float:
        """The cadence at which the pedals drive the flywheel."""
        return self._flywheel_mps / _METRES_PER_TURN * 60

    def push(self, power_w: float) -> None:
        """One tick in simulation mode."""
        # Less mass to accelerate comes to the same as more time to do it in.
        dt_s = TICK_S * (_FLYWHEEL_LIGHTNESS if power_w > 0 else 1.0)
        step = advance(self._flywheel_mps, power_w, self.gradient_pct, dt_s, _TRAINER_PARAMS)
        self._flywheel_mps = step.speed_mps

    def spin(self, cadence_rpm: float) -> None:
        """Turn at this cadence, as in ERG, where resistance adapts to it."""
        self._flywheel_mps = cadence_rpm / 60 * _METRES_PER_TURN

    def settling_rpm(self, power_w: float) -> float:
        """The cadence at which this power would be in balance."""
        p = _TRAINER_PARAMS
        slope = math.atan(self.gradient_pct / 100)
        weight_n = p.total_mass_kg * 9.81
        constant_n = weight_n * (math.sin(slope) + p.crr * math.cos(slope))
        drag = 0.5 * p.air_density_kg_m3 * p.cda_m2
        low, high = 0.0, 50.0
        for _ in range(16):  # to within 1 mm/s
            v = (low + high) / 2
            if (constant_n + drag * v * v) * v < p.drivetrain_efficiency * power_w:
                low = v
            else:
                high = v
        return low / _METRES_PER_TURN * 60


class SoloRoad:
    """A road for a rider without a bridge: flat unless told otherwise, with the
    usual gears. Does what the bridge does, with nothing in between."""

    def __init__(
        self, trainer: SimulatedTrainer, gradient_at: Callable[[float], float] = lambda _m: 0.0
    ) -> None:
        self._trainer = trainer
        self._gradient_at = gradient_at
        self._gears = Drivetrain()
        self._params = RideParams()
        self.gear = self._gears.neutral_gear
        self.speed_mps = 0.0
        self.distance_m = 0.0
        trainer.controlled = True
        self._resist()

    def look(self) -> RoadView:
        gradient_pct = self._gradient_at(self.distance_m)
        return RoadView(gradient_pct, self.speed_mps, self.gear, self.distance_m)

    def shift(self, steps: int) -> None:
        self.gear = self._gears.clamp(self.gear + steps)
        self._resist()

    def roll(self, power_w: float) -> None:
        """One tick."""
        gradient_pct = self._gradient_at(self.distance_m)
        step = advance(self.speed_mps, power_w, gradient_pct, TICK_S, self._params)
        self.speed_mps = step.speed_mps
        self.distance_m += step.distance_m
        self._resist()

    def _resist(self) -> None:
        self._trainer.gradient_pct = geared_gradient(
            self._gradient_at(self.distance_m), self._gears.relative(self.gear), self._params
        )


class SimulatedRider:
    """Generates one ride. The same seed on the same road, with the same
    requests to the trainer at the same moments, always gives the same ride.

    `warmup_s=0` starts at steady effort with the heart rate already settled.
    The rider starts from rest either way. `road` can be replaced before the
    ride; by default they ride a flat one alone.
    """

    def __init__(self, seed: int | None = None, *, warmup_s: float = DEFAULT_WARMUP_S) -> None:
        # Pick a concrete seed even when none is given, so it can be logged
        # and an interesting ride replayed.
        self.seed = random.randrange(2**32) if seed is None else seed
        self._rng = random.Random(self.seed)
        self._power_wobble = _Wobble(self._rng, sigma=5.0)
        self._cadence_wobble = _Wobble(self._rng, sigma=0.8)

        self.trainer = SimulatedTrainer()
        self.road: Road = SoloRoad(self.trainer)

        self._time_s = 0.0
        self._ticks = 0

        self._warmup_s = warmup_s
        self._phase: _Phase = "warmup" if warmup_s > 0 else "steady"
        self._phase_left_s = warmup_s if warmup_s > 0 else self._rng.uniform(*_STEADY_S)
        self._mood_w = self._rng.uniform(*_STEADY_W)

        # Off the pedals until told otherwise. Only others set this.
        self.resting = False
        self._pedalling = True
        self._power_w = 0.0
        self._cadence_rpm = 0.0
        self._reserve = 1.0  # 1 fresh, 0 empty
        self._heart_bpm = _settled_bpm(_WARMUP_START_W if warmup_s > 0 else self._mood_w)

        self._gear: int | None = None  # as last seen
        self._shifting = 0  # direction of the shifts under way
        self._hands_off_s = 0.0  # until the next shift is allowed
        self._last_speed_mps = 0.0
        self._last_distance_m = 0.0

    def advance(self, dt_s: float) -> list[dict]:
        """Move the ride forward by `dt_s` and return the readings that fell
        due, oldest first.

        The ride itself runs on fixed `TICK_S` ticks, so how the caller slices
        time doesn't change it."""
        self._time_s += dt_s
        readings: list[dict] = []
        while self._time_s >= (self._ticks + 1) * TICK_S:
            self._tick()
            readings.append(self._trainer_reading())
            if self._ticks % _TICKS_PER_HR_READING == 0:
                readings.append(self._hr_reading())
            self._ticks += 1
        return readings

    # ---- the ride --------------------------------------------------------

    def _tick(self) -> None:
        view = self.road.look()
        self._next_phase(view)

        if self._last_speed_mps > 1 and view.speed_mps == 0:
            # Put down at the start of another course: begin again from rest.
            self.trainer.spin(0.0)
            self._power_w = self._cadence_rpm = 0.0
        self._last_speed_mps = view.speed_mps
        if view.distance_m < self._last_distance_m:
            # A new ride has put the gear back. Nobody chose it, so it's the
            # rider's own to change.
            self._gear = None
        self._last_distance_m = view.distance_m

        if self.resting:
            self._pedalling = False
            self._power_w = self._cadence_rpm = 0.0
            self.trainer.push(0.0)
        elif self.trainer.erg_watts is not None:
            self._ride_erg(self.trainer.erg_watts)
        else:
            self._ride_road(view)

        if isinstance(self.road, SoloRoad):
            self.road.roll(self._power_w)
        self._reserve += (_THRESHOLD_W - self._power_w) * TICK_S / _RESERVE_J
        self._reserve = _clamp(self._reserve, 0.0, 1.0)
        self._heart_bpm = _approach(self._heart_bpm, _settled_bpm(self._power_w), _HEART_TAU_S)

    def _ride_erg(self, target_w: int) -> None:
        """The trainer brakes until the power is right, and the legs slow down
        for a moment under a target that has just gone up."""
        self._pedalling = True
        self._shifting = 0
        rpm = _clamp(_ERG_RPM - 0.08 * (target_w - self._power_w), 60.0, 100.0)
        self._cadence_rpm = _approach(self._cadence_rpm, rpm, _LEGS_TAU_S)
        self._power_w = _approach(self._power_w, target_w, _ERG_TAU_S)
        self.trainer.spin(self._cadence_rpm)

    def _ride_road(self, view: RoadView) -> None:
        effort_w = self._effort_w(view)
        wanted_w = 0.0 if self._phase == "coast" else effort_w
        threshold = _STOP_BELOW_W if self._pedalling else _START_ABOVE_W
        self._pedalling = wanted_w >= threshold or view.gradient_pct > _HILL_PCT
        self._shift(view, max(effort_w, _ROLLING_W))

        flywheel_rpm = self.trainer.flywheel_rpm
        if not self._pedalling:
            self._cadence_rpm = _approach(self._cadence_rpm, 0.0, _STOP_TAU_S)
            self._power_w = _approach(self._power_w, 0.0, _STOP_TAU_S)
            if self._cadence_rpm < 8 or self._power_w < 2:
                self._cadence_rpm = self._power_w = 0.0
        elif self._cadence_rpm < flywheel_rpm - 8:
            # Nothing to push against until the legs have caught up.
            self._cadence_rpm = _approach(
                self._cadence_rpm, min(flywheel_rpm, _SPIN_RPM[1]), _STOP_TAU_S
            )
            self._power_w = 0.0
        else:
            self._cadence_rpm = min(flywheel_rpm, _SPIN_RPM[1])
            able_w = _MAX_TORQUE_NM * max(self._cadence_rpm, _HEAVE_RPM) * math.tau / 60
            self._power_w = min(
                able_w,
                _approach(
                    self._power_w, wanted_w * _fade(self._cadence_rpm, *_SPIN_RPM), _LEGS_TAU_S
                ),
            )
        self.trainer.push(self._power_w)

    def _effort_w(self, view: RoadView) -> float:
        """How hard to push here, when pedalling."""
        grade = view.gradient_pct
        effort_w = self._mood_w
        if self._phase == "warmup":
            remaining = max(0.0, self._phase_left_s / self._warmup_s)
            effort_w += (_WARMUP_START_W - effort_w) * remaining

        if grade > 0:
            bonus = min(_MAX_CLIMB_BONUS, _CLIMB_BONUS_PER_PCT * grade)
            freshness = _TIRED_BONUS + (1 - _TIRED_BONUS) * self._reserve
            # A surge is an extra effort already.
            bonus *= freshness * (0.3 if self._phase == "surge" else 1.0)
            effort_w = min(_MAX_EFFORT_W, effort_w * (1 + bonus))
        else:
            effort_w *= max(0.0, 1 + _DESCENT_EASE_PER_PCT * grade)
        if grade <= _HILL_PCT:
            effort_w *= _fade(view.speed_mps, *_FAST_MPS)
        return effort_w

    def _next_phase(self, view: RoadView) -> None:
        hill = view.gradient_pct > _HILL_PCT
        self._phase_left_s -= TICK_S
        if self._phase_left_s > 0 and not (self._phase == "coast" and hill):
            return
        options: dict[_Phase, float]
        if self._phase == "steady":
            options = {"surge": 0.45, "coast": 0.3, "steady": 0.25}
        elif self._phase == "surge":
            options = {"steady": 0.6, "coast": 0.4}
        else:  # after a warm-up or a coast, settle in
            options = {"steady": 1.0}
        if hill:
            options.pop("coast", None)
        if self._reserve < 0.3:
            options.pop("surge", None)
        self._phase = self._rng.choices(list(options), weights=list(options.values()))[0]

        if self._phase == "coast":
            self._phase_left_s = self._rng.uniform(*_COAST_S)
        elif self._phase == "surge":
            self._phase_left_s = self._rng.uniform(*_SURGE_S)
            self._mood_w = self._rng.uniform(*_SURGE_W)
        else:
            self._phase_left_s = self._rng.uniform(*_STEADY_S)
            self._mood_w = self._rng.uniform(*_STEADY_W)

    # ---- gears -----------------------------------------------------------

    def _shift(self, view: RoadView, power_w: float) -> None:
        """Shift for where the cadence is heading rather than for where it is:
        the flywheel takes seconds to follow, and waiting for it would mean
        shifting too far."""
        self._hands_off_s -= TICK_S
        if self._gear is not None and view.gear != self._gear:
            self._hands_off_s = _LEAVE_GEAR_S
            self._shifting = 0
        self._gear = view.gear
        if not self.trainer.controlled:
            return

        now_rpm = self.trainer.flywheel_rpm
        rpm = self.trainer.settling_rpm(power_w)
        if self._hands_off_s > 0:
            bogged_down = self._pedalling and rpm < _BOGGED_DOWN_RPM
            if self._shifting or not bogged_down:
                return
        # Not before the legs agree, e.g. when setting off.
        if rpm < _COMFORT_RPM[0] and now_rpm < _IDEAL_RPM[1]:
            self._shifting = -1
        elif rpm > _COMFORT_RPM[1] and now_rpm > _IDEAL_RPM[0]:
            self._shifting = 1
        elif (self._shifting < 0 and rpm >= _IDEAL_RPM[0]) or (
            self._shifting > 0 and rpm <= _IDEAL_RPM[1]
        ):
            self._shifting = 0
        if self._shifting:
            self.road.shift(self._shifting)
            self._gear = self.road.look().gear
            self._hands_off_s = TICK_S if rpm < _HURRY_RPM else _CLICK_S

    # ---- readings --------------------------------------------------------

    def _trainer_reading(self) -> dict:
        power_w = self._power_w + self._power_wobble.next()
        cadence_rpm = self._cadence_rpm + self._cadence_wobble.next()
        if self._power_w == 0:
            power_w = 0.0
        if self._cadence_rpm == 0:
            cadence_rpm = 0.0
        # Rounded to the resolution FTMS has on the wire.
        reading = IndoorBikeReading(
            instantaneous_speed_kmh=round(self.trainer.speed_mps * 3.6, 2),
            instantaneous_cadence_rpm=round(max(0.0, cadence_rpm) * 2) / 2,
            instantaneous_power_w=round(max(0.0, power_w)),
        )
        return {
            "address": TRAINER_ADDRESS,
            "service": "trainer",
            **dataclasses.asdict(reading),
        }

    def _hr_reading(self) -> dict:
        reading = HeartRateReading(bpm=round(self._heart_bpm))
        return {"address": HR_ADDRESS, "service": "hr", **dataclasses.asdict(reading)}
