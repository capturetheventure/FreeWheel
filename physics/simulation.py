"""Power → speed: a point mass on a slope.

The rider's power, less drivetrain loss, goes into kinetic energy and into
work against three forces:

    d(½·m·v²)/dt = η·P - (F_gravity + F_rolling + F_drag)·v

    F_gravity = m·g·sin(θ)            θ = atan(gradient / 100)
    F_rolling = m·g·cos(θ)·Crr
    F_drag    = ½·rho·CdA·v²          (still air)

Why energy and not `dv/dt = (P/v - F)/m`: that form divides by speed, which is
singular exactly where every ride begins. In terms of energy, standing still
is an ordinary state.

Each step is solved implicitly (backward Euler): the forces are evaluated at
the *new* speed. That buys several properties at any step size, with no
clamps or special cases:

* It can't overshoot or oscillate around the steady-state speed.
* More power, less gradient or a higher starting speed never ends up slower.
* Speed never goes negative: a rider who runs out of energy on a climb stops
  (puts a foot down) rather than rolling backwards.
* Energy balances exactly: work in = work out + change in kinetic energy.

The price is first-order accuracy, which `MAX_STEP_S` keeps negligible.

Left out, because each needs an input we don't have or changes little: wind,
drafting, braking, cornering, and the rotational inertia of the wheels (about
1 % extra effective mass, felt only while accelerating).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import NamedTuple

G = 9.80665  # standard gravity, m/s²

# Longer intervals are split into steps of at most this. It matches the
# bridge's 20 Hz tick, so in normal running one tick is one step.
MAX_STEP_S = 0.05


@dataclass(frozen=True)
class RideParams:
    """Everything about the rider, bike and air that isn't an input per step.

    The defaults describe an average rider on a road bike, hands on the hoods,
    on decent tarmac at sea level.
    """

    rider_mass_kg: float = 75.0
    bike_mass_kg: float = 8.0
    cda_m2: float = 0.32  # drag area: ~0.40 upright, ~0.30 in the drops, ~0.23 on aero bars
    crr: float = 0.004  # rolling resistance: good road tyres on asphalt
    air_density_kg_m3: float = 1.225  # ISA sea level, 15 °C
    drivetrain_efficiency: float = 0.976  # clean chain, pedal to hub

    @property
    def total_mass_kg(self) -> float:
        return self.rider_mass_kg + self.bike_mass_kg


class Step(NamedTuple):
    speed_mps: float  # speed at the end of the interval
    distance_m: float  # distance covered during it


def advance(
    speed_mps: float,
    power_w: float,
    gradient_pct: float,
    dt_s: float,
    params: RideParams,
) -> Step:
    """Ride for `dt_s` seconds at constant power and gradient.

    Negative power counts as zero (a freewheel can't drive the bike
    backwards), and a non-positive `dt_s` changes nothing.
    """
    if dt_s <= 0:
        return Step(speed_mps, 0.0)

    mass = params.total_mass_kg
    slope = math.atan(gradient_pct / 100.0)
    # Gravity and rolling resistance don't depend on speed. Their sum is
    # negative on a descent steep enough to roll down unaided.
    constant_force = mass * G * (math.sin(slope) + params.crr * math.cos(slope))
    drag_factor = 0.5 * params.air_density_kg_m3 * params.cda_m2
    wheel_power = params.drivetrain_efficiency * max(power_w, 0.0)

    steps = math.ceil(dt_s / MAX_STEP_S)
    h = dt_s / steps
    distance = 0.0
    for _ in range(steps):
        speed_mps = _implicit_step(speed_mps, wheel_power, constant_force, drag_factor, mass, h)
        distance += speed_mps * h
    return Step(speed_mps, distance)


def _implicit_step(
    v0: float, wheel_power: float, constant_force: float, drag_factor: float, mass: float, h: float
) -> float:
    """Solve ½·m·(v² - v0²) = h·(P - (F + k·v²)·v) for the new speed v ≥ 0.

    Divided by ½·m that is the cubic a·v³ + v² + 2·b·v - c = 0 with a, c ≥ 0.
    It is convex for v ≥ 0 and -c ≤ 0 at v = 0, so Newton's method started
    anywhere above the root walks down to it without overshooting.
    """
    a = 2.0 * h * drag_factor / mass
    b = h * constant_force / mass
    c = v0 * v0 + 2.0 * h * wheel_power / mass

    # Without drag the cubic is a quadratic; its root is the starting point,
    # since drag can only lower it. Two forms of the same root, each avoiding
    # the subtraction of nearly equal numbers.
    root = math.sqrt(b * b + c)
    v = root - b if b <= 0 else c / (root + b)
    if v == 0.0:
        return 0.0

    for _ in range(50):  # converges in 2-4; the bound only guards against a hang
        correction = (((a * v + 1.0) * v + 2.0 * b) * v - c) / ((3.0 * a * v + 2.0) * v + 2.0 * b)
        v -= correction
        if abs(correction) <= 1e-12 * v:
            break
    return max(v, 0.0)
