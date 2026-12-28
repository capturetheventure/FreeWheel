"""What the simulated rider sees of the ride, and their shifter.

Like a real rider they feel the road through the trainer, look at the screen and
press buttons. The trainer is `sensors.sim.SimulatedRadio`'s business; this is
the rest.
"""

from __future__ import annotations

from bridge.state import FusedState
from bridge.trainer import TrainerDriver
from sensors.sim_rider import RoadView


class SimulatedRoad:
    """The `sensors.sim_rider.Road` that the bridge's rider is on."""

    def __init__(self, state: FusedState, trainer: TrainerDriver) -> None:
        self._state = state
        self._trainer = trainer

    def look(self) -> RoadView:
        state = self._state
        return RoadView(state.gradient_pct, state.speed_mps, self._trainer.gear, state.distance_m)

    def shift(self, steps: int) -> None:
        # They shift by feel. In a pause no gear feels different from another,
        # and they would go through all of them.
        if self._trainer.follows_ride:
            self._trainer.shift_gear(steps)
