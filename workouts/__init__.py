"""Structured workouts: what they are made of, the ones that ship with
FreeWheel, and reading them from files.

    model.py     segments, workouts, and what a segment asks for at a moment
    standard.py  the workouts FreeWheel comes with
    zwo.py       `.zwo` files -> workouts

No asyncio, no clock, and no knowledge of the bridge. `bridge.workout_player`
takes a rider through one.
"""

from workouts.model import FtpTest, Note, Segment, Workout, WorkoutError
from workouts.standard import STANDARD_WORKOUTS
from workouts.zwo import load_workout, parse

__all__ = [
    "STANDARD_WORKOUTS",
    "FtpTest",
    "Note",
    "Segment",
    "Workout",
    "WorkoutError",
    "load_workout",
    "parse",
]
