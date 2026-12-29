"""The climbs of a road, from its heights alone.

A stretch belongs to a climb while it rises by `STEEP_PCT` or more. Two of them with a
short rest in between, that gives back next to nothing, are one climb. What is long, high
and steep enough in the end is worth a name and a time.

The heights are smoothed once more than `route.py` does, so that one dip of a noisy
recording doesn't end a climb.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from itertools import accumulate, pairwise

# How far apart the heights should be, and over how much road each is averaged.
CELL_M = 10.0
SMOOTHED_OVER_M = 100.0

STEEP_PCT = 2.0
# Between two parts of one climb, at most.
MAX_GAP_M = 150.0
MAX_LOSS_M = 3.0

MIN_LENGTH_M = 400.0
MIN_GAIN_M = 15.0
MIN_AVERAGE_PCT = 3.0


@dataclass(frozen=True)
class Climb:
    name: str  # within its route
    start_m: float
    # On a loop it may end in the next lap: `start_m + length_m` past the route's end.
    length_m: float
    gain_m: float

    @property
    def end_m(self) -> float:
        return self.start_m + self.length_m

    @property
    def average_pct(self) -> float:
        return 100 * self.gain_m / self.length_m


def find_climbs(heights: Sequence[float], cell_m: float, *, is_loop: bool) -> tuple[Climb, ...]:
    """In the order one comes to their foot. `heights` are `cell_m` apart from the start to
    the end; on a loop the last one is the first one again."""
    cells = len(heights) - 1
    smooth = _smoothed(heights, round(SMOOTHED_OVER_M / cell_m / 2), is_loop)
    first = 0
    if is_loop:
        # Laid out from its lowest point, no climb is cut in two by the ends.
        first = min(range(cells), key=smooth.__getitem__)
        smooth = [smooth[(first + i) % cells] for i in range(cells + 1)]

    found = []
    for start, end in _joined(_steep_parts(smooth, cell_m), smooth, cell_m):
        length, gain = (end - start) * cell_m, smooth[end] - smooth[start]
        if length >= MIN_LENGTH_M and gain >= MIN_GAIN_M and 100 * gain / length >= MIN_AVERAGE_PCT:
            found.append((((first + start) % cells) * cell_m, length, gain))
    found.sort()
    return tuple(
        Climb("The climb" if len(found) == 1 else f"Climb {i}", *climb)
        for i, climb in enumerate(found, 1)
    )


def _smoothed(heights: Sequence[float], reach: int, is_loop: bool) -> list[float]:
    """Each averaged with `reach` neighbours on both sides, or as many as both sides have."""
    last = len(heights) - 1
    if is_loop:
        reach = min(reach, last // 2)
        around = [heights[i % last] for i in range(-reach, last + reach + 1)]
        sums = [0.0, *accumulate(around)]
        width = 2 * reach + 1
        return [(sums[i + width] - sums[i]) / width for i in range(last + 1)]
    sums = [0.0, *accumulate(heights)]
    result = []
    for i in range(last + 1):
        near = min(reach, i, last - i)
        result.append((sums[i + near + 1] - sums[i - near]) / (2 * near + 1))
    return result


def _steep_parts(heights: list[float], cell_m: float) -> list[tuple[int, int]]:
    parts: list[tuple[int, int]] = []
    for i, (a, b) in enumerate(pairwise(heights)):
        if 100 * (b - a) / cell_m < STEEP_PCT:
            continue
        if parts and parts[-1][1] == i:
            parts[-1] = (parts[-1][0], i + 1)
        else:
            parts.append((i, i + 1))
    return parts


def _joined(
    parts: list[tuple[int, int]], heights: list[float], cell_m: float
) -> list[tuple[int, int]]:
    joined: list[tuple[int, int]] = []
    for start, end in parts:
        if joined:
            before = joined[-1]
            gap_m, loss_m = (start - before[1]) * cell_m, heights[before[1]] - heights[start]
            if gap_m <= MAX_GAP_M and loss_m <= MAX_LOSS_M:
                joined[-1] = (before[0], end)
                continue
        joined.append((start, end))
    return joined
