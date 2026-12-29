"""Virtual gears: what a gear feels like, as a gradient for the trainer.

A trainer that is told "simulate this road" resists by the speed of its own
flywheel, which the chain drives in one fixed gear. The rider's virtual gear
exists only here. `k` is its ratio relative to the neutral gear, in which the
trainer feels exactly as it does without gears.

At the same cadence, a real bike in a gear `k` times as big

  * covers `k` times the distance per turn of the pedals, so whatever holds the
    bike back is felt `k` times as strongly at the pedals;
  * goes `k` times as fast, and air resistance grows with the square of that.

As forces in percent of the total weight, which is what a gradient is:

    felt(k) = k · (gradient + rolling + air · k²)

The trainer already adds the rolling and air resistance of the neutral gear by
itself, so the gradient that makes up the difference is

    k · gradient  +  road(k) - road(1)      with road(k) = k · (rolling + air · k²)

`air` is taken at one fixed speed, `REFERENCE_SPEED_MPS`: following the real
speed would make the resistance creep for seconds after every shift.

Two departures from the formula, both to keep the extremes usable:

  * Above the neutral gear, `road` goes on as a straight line. The cube would
    make the biggest gears a wall (19 % on the flat instead of 7 %).
  * Downhill the gradient itself isn't multiplied. It pushes, so a bigger gear
    would otherwise feel *easier*. On a real descent the bike is fast enough
    for the air to prevent that.

So a bigger gear is never easier than a smaller one, on any gradient.

Everything goes into the gradient, although FTMS has fields for rolling and
wind resistance too: many trainers ignore those, and shifting on the flat
would do nothing on them.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from physics.simulation import G, RideParams

# Chainring teeth divided by sprocket teeth. As many gears as in the usual virtual
# drivetrain (Zwift's 24, which other apps have adopted), and the same upwards from
# the neutral one, in steps of about 7 %. Downwards it goes on where that and real
# bikes end, at 0.75: there a rider of 100 W has to stop at 12 %, since below some
# 50 rpm nobody likes to pedal. The easiest gear makes such a wall as light as the flat.
DEFAULT_RATIOS = (
    *(0.39, 0.50, 0.62, 0.77, 0.93, 1.11, 1.31, 1.53, 1.75, 1.97, 2.18, 2.40),
    *(2.61, 2.82, 3.03, 3.24, 3.49, 3.74, 3.99, 4.24, 4.54, 4.84, 5.14, 5.49),
)

# The neutral gear is the one closest to this: 34 x 14, a middling gear.
NEUTRAL_RATIO = 2.4

REFERENCE_SPEED_MPS = 30 / 3.6

# Shifting never asks for more than this, though the road itself may. Few
# trainers can simulate it, and some refuse values beyond their range outright,
# which would leave the rider in the previous gear without a word.
MAX_GEARED_GRADIENT_PCT = 20.0


@dataclass(frozen=True)
class Drivetrain:
    """Gears from easiest to hardest. They are numbered from 1."""

    ratios: tuple[float, ...] = DEFAULT_RATIOS

    def __post_init__(self) -> None:
        if len(self.ratios) < 2:
            raise ValueError("a drivetrain needs at least 2 gears")
        if not all(0.2 <= r <= 10 for r in self.ratios):
            raise ValueError("gear ratios must be between 0.2 and 10")
        if any(b <= a for a, b in zip(self.ratios, self.ratios[1:], strict=False)):
            raise ValueError("gear ratios must increase")

    @classmethod
    def of(cls, ratios: Sequence[float]) -> Drivetrain:
        """From ratios in any order; equal ones count once."""
        return cls(tuple(sorted(set(ratios))))

    @property
    def count(self) -> int:
        return len(self.ratios)

    @property
    def neutral_gear(self) -> int:
        gears = range(1, self.count + 1)
        return min(gears, key=lambda gear: abs(self.ratios[gear - 1] - NEUTRAL_RATIO))

    def clamp(self, gear: int) -> int:
        return max(1, min(self.count, gear))

    def relative(self, gear: int) -> float:
        """`k`: how much bigger than the neutral gear this one is."""
        return self.ratios[gear - 1] / self.ratios[self.neutral_gear - 1]


def geared_gradient(gradient_pct: float, k: float, params: RideParams) -> float:
    """The gradient that makes a trainer on this road feel like gear `k`."""
    rolling = 100 * params.crr
    drag_n = 0.5 * params.air_density_kg_m3 * params.cda_m2 * REFERENCE_SPEED_MPS**2
    air = 100 * drag_n / (params.total_mass_kg * G)

    # road(k) - road(1)
    if k <= 1:
        extra = k * (rolling + air * k * k) - (rolling + air)
    else:
        extra = (k - 1) * (rolling + 3 * air)  # the tangent at k = 1
    geared = (k * gradient_pct if gradient_pct > 0 else gradient_pct) + extra
    if k <= 1:
        return geared
    return min(geared, max(gradient_pct, MAX_GEARED_GRADIENT_PCT))
