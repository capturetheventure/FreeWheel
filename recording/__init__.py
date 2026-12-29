"""Rides on disk: a crash-safe journal while riding, a FIT file afterwards.

    ride.py      one second of riding (`Sample`), and totals over many of them
    recorder.py  writing a ride as it happens, saving it, recovering lost ones
    fit.py       samples -> the bytes of a FIT activity
    reader.py    a saved FIT file -> its totals, or its way second by second

No asyncio and no knowledge of the bridge. `bridge.session` decides when a
ride starts and ends and what goes into a sample.
"""

from recording.reader import NotARideError, SavedTotals, Track, read_totals, read_track
from recording.recorder import Recorder, recover_rides
from recording.ride import RideSummary, Sample, summarize

__all__ = [
    "NotARideError",
    "Recorder",
    "RideSummary",
    "Sample",
    "SavedTotals",
    "Track",
    "read_totals",
    "read_track",
    "recover_rides",
    "summarize",
]
