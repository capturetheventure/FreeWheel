"""What recorders and planners get wrong, taken out of a raw track.

Every step looks for one kind of mistake and leaves a track without it exactly
as it was. They work on points (x, y) in metres and their heights, `None` where
the file has none:

* **Jumps.** The position is somewhere else for a moment, then back.
* **Stops.** The recorder goes on while the rider stands, and the position
  wanders about the spot.
* **Lost heights.** A 0, or the last height for ever, while there is no signal.
* **Hills that the road goes through.** A planner that knows only the surface
  takes a road over the mountain above its tunnel, or down into the valley
  below its bridge.
* **Noise.** Heights that are metres off, each on its own.
"""

from __future__ import annotations

from bisect import bisect_left
from collections.abc import Callable
from itertools import pairwise
from math import hypot
from statistics import fmean, median

XY = tuple[float, float]
Track = tuple[list[XY], list[float | None]]

# A gap in a recording is a jump if it is this long, and this many times as long
# as nearly all others. A planner sets its points as far apart as it likes, so
# there nothing stands out.
JUMP_M = 30.0
JUMP_TIMES_USUAL = 3.0
# After this many points in another place it is no mistake.
JUMP_POINTS = 10
# There and back is at least this much longer than going straight on. Out of a
# tunnel the track goes on from where it is, which isn't longer at all.
JUMP_DETOUR = 3.0
SAME_POINT_M = 0.1
# Too few points to know what is usual.
MIN_RECORDED = 20

# Who rides further than the second within a circle of the first isn't getting
# anywhere. The tightest hairpin takes half of that.
STOPS = ((4.0, 20.0), (12.0, 60.0))

# Heights break off where they change by more than this between two points, and
# more steeply than any road.
BREAK_M = 10.0
BREAK_GRADIENT = 0.5
# A stretch between two breaks is a mistake up to this length. A longer one is
# only if its height never changes.
LOST_M = 500.0

# Heights that are no further off than this are taken as they are.
CALM_M = 0.8
END_POINTS = 25

# The steepest streets in the world have about 35 %. More than that, over the
# length of the smoothing, is the ground above or below the road.
STEEPEST_ROAD = 0.35
# Longer than most tunnels and bridges on roads that are open to bicycles.
THROUGH_M = 3000.0
# A hill begins where its slope does.
FOOT_GRADIENT = 0.08
# What is left between the two ends has to be a road, too.
THROUGH_GRADIENT = 0.2


# ---------------------------------------------------------------------------
# Positions
# ---------------------------------------------------------------------------


def without_jumps(xy: list[XY], elevation: list[float | None]) -> Track:
    """Leaves out points that are far from those before and after."""
    gaps = [_gap(a, b) for a, b in pairwise(xy)]
    moved = sorted(gap for gap in gaps if gap >= 1)
    if len(moved) < MIN_RECORDED:
        return xy, elevation
    far = max(JUMP_M, JUMP_TIMES_USUAL * moved[len(moved) * 9 // 10])
    starts = [0, *(i + 1 for i, gap in enumerate(gaps) if gap > far)]
    pieces = [range(a, b) for a, b in zip(starts, [*starts[1:], len(xy)], strict=True)]

    kept = list(pieces[0])
    for piece, following in pairwise(pieces[1:]):
        before, after = xy[kept[-1]], xy[following[0]]
        way = (
            _gap(before, xy[piece[0]])
            + sum(gaps[piece[0] : piece[-1]])
            + _gap(xy[piece[-1]], after)
        )
        there_and_back = way > JUMP_DETOUR * _gap(before, after)
        # A planner's dead end leads back to the very same point.
        planned = _gap(before, after) < SAME_POINT_M
        if len(piece) > JUMP_POINTS or not there_and_back or planned:
            kept += piece
    if len(pieces) > 1:
        kept += pieces[-1]
    return [xy[i] for i in kept], [elevation[i] for i in kept]


def without_stops(xy: list[XY], elevation: list[float | None]) -> Track:
    """Draws the points recorded while standing together into one."""
    for radius, path in STOPS:
        xy, elevation = _gathered(xy, elevation, radius, path)
    return xy, elevation


def _gathered(xy: list[XY], elevation: list[float | None], radius: float, path: float) -> Track:
    travelled = [0.0]
    for a, b in pairwise(xy):
        travelled.append(travelled[-1] + _gap(a, b))
    kept_xy: list[XY] = []
    kept_elevation: list[float | None] = []
    i = 0
    while i < len(xy):
        last = _stays(xy, xy[i], i, radius)
        if travelled[last] - travelled[i] <= path:
            kept_xy.append(xy[i])
            kept_elevation.append(elevation[i])
            i += 1
            continue
        # The first point was at the edge of it: look again from the middle.
        middle = _middle(xy[i : last + 1])
        last = max(last, _stays(xy, middle, last, radius * 1.25))
        middle = _middle(xy[i : last + 1])
        while kept_xy and _gap(kept_xy[-1], middle) < radius:
            kept_xy.pop()
            kept_elevation.pop()
        known = [e for e in elevation[i : last + 1] if e is not None]
        kept_xy.append(middle)
        kept_elevation.append(median(known) if known else None)
        i = last + 1
    return kept_xy, kept_elevation


def _stays(xy: list[XY], centre: XY, start: int, radius: float) -> int:
    """The last point from `start` on before the track leaves a circle."""
    last = start
    while last + 1 < len(xy) and _gap(xy[last + 1], centre) <= radius:
        last += 1
    return last


def _middle(points: list[XY]) -> XY:
    # The median isn't drawn along by the way in and out.
    return median(x for x, _ in points), median(y for _, y in points)


# ---------------------------------------------------------------------------
# Heights
# ---------------------------------------------------------------------------


def without_lost_heights(
    distance: list[float], elevation: list[float | None]
) -> list[float | None]:
    """Takes out heights that break off from those around them: a single wrong
    one, or as many as were recorded without a signal."""
    known = [i for i, e in enumerate(elevation) if e is not None]
    if len(known) < 3:
        return elevation

    def breaks(a: int, b: int) -> bool:
        rise = abs(elevation[b] - elevation[a])
        return rise > BREAK_M and rise > BREAK_GRADIENT * (distance[b] - distance[a])

    pieces = [[known[0]]]
    for a, b in pairwise(known):
        if breaks(a, b):
            pieces.append([b])
        else:
            pieces[-1].append(b)
    if len(pieces) == 1:
        return elevation

    def length(piece: list[int]) -> float:
        return distance[piece[-1]] - distance[piece[0]]

    def is_lost(piece: list[int]) -> bool:
        if len(piece) > 2 and len({elevation[i] for i in piece}) == 1:
            return True
        return length(piece) <= LOST_M

    # From the longest outwards: what fits on to it is right, and so on.
    longest = max(range(len(pieces)), key=lambda n: length(pieces[n]))
    result = list(elevation)
    edge = pieces[longest][-1]
    for piece in pieces[longest + 1 :]:
        if breaks(edge, piece[0]) and is_lost(piece):
            for i in piece:
                result[i] = None
        else:
            edge = piece[-1]
    edge = pieces[longest][0]
    for piece in reversed(pieces[:longest]):
        if breaks(piece[-1], edge) and is_lost(piece):
            for i in piece:
                result[i] = None
        else:
            edge = piece[0]
    return result


def at_end(distance: list[float], elevation: list[float]) -> float:
    """The height at the last point. Where heights are noisy, that of a straight
    line through as many as it takes for their errors to cancel out."""
    if noise(elevation) <= CALM_M:
        return elevation[-1]
    x = [d - distance[-1] for d in distance[-END_POINTS:]]
    y = elevation[-END_POINTS:]
    mean_x, mean_y = fmean(x), fmean(y)
    spread = sum((a - mean_x) ** 2 for a in x)
    rise = sum((a - mean_x) * (b - mean_y) for a, b in zip(x, y, strict=True))
    return mean_y - mean_x * rise / spread


def through_hills(elevation: list[float], step: float, is_loop: bool) -> list[float]:
    """Heights every `step` metres, smoothed already. Where they are steeper than
    any road up and then down again, or down and then up, the road goes straight
    through. What is too steep and stays so is spread out."""
    slope = [(b - a) / step for a, b in pairwise(elevation)]
    if all(abs(s) <= STEEPEST_ROAD for s in slope):
        return elevation
    result = list(elevation)
    steep = [i for i, s in enumerate(slope) if abs(s) > STEEPEST_ROAD]
    done = -1
    for a in steep:
        if a <= done:
            continue
        # As far as the same hill may reach.
        back = [
            b
            for b in steep[bisect_left(steep, a) :]
            if (b - a) * step <= THROUGH_M and slope[b] * slope[a] < 0
        ]
        for b in reversed(back):
            up = 1 if slope[a] > 0 else -1
            start, end = a, b + 1
            while start > done + 1 and slope[start - 1] * up > FOOT_GRADIENT:
                start -= 1
            while end < len(slope) and -slope[end] * up > FOOT_GRADIENT:
                end += 1
            rise = result[end] - result[start]
            if abs(rise) > THROUGH_GRADIENT * (end - start) * step:
                continue
            for i in range(start, end + 1):
                result[i] = result[start] + rise * (i - start) / (end - start)
            done = end
            break
    return _spread(result, step, is_loop)


def _spread(elevation: list[float], step: float, is_loop: bool) -> list[float]:
    """The middle between the lowest road above all heights and the highest one
    below them, neither steeper than a road can be. The same where nothing was."""
    most = STEEPEST_ROAD * step
    if all(abs(b - a) <= most + 1e-9 for a, b in pairwise(elevation)):
        return elevation
    last = len(elevation) - 1

    def limited(pick: Callable[[float, float], float], allowance: float) -> list[float]:
        line = list(elevation)
        # A second lap carries what comes over the line of a loop.
        for _ in range(2 if is_loop else 1):
            for i in range(1, last + 1):
                line[i] = pick(line[i], line[i - 1] + allowance)
            for i in range(last - 1, -1, -1):
                line[i] = pick(line[i], line[i + 1] + allowance)
            if is_loop:
                line[0] = line[last] = pick(line[0], line[last])
        return line

    low, high = limited(min, most), limited(max, -most)
    return [(a + b) / 2 for a, b in zip(low, high, strict=True)]


def noise(elevation: list[float]) -> float:
    """How far heights at even distances are off, each on its own, in metres. A
    road that rolls has hardly any, and whole metres count as none."""
    if len(elevation) < MIN_RECORDED:
        return 0.0
    bends = [
        abs(a - 2 * b + c) for a, b, c in zip(elevation, elevation[1:], elevation[2:], strict=False)
    ]
    # For errors that spread normally, the median of these is 0.6745 * sqrt(6) of them.
    return median(bends) / 1.652


def _gap(a: XY, b: XY) -> float:
    return hypot(b[0] - a[0], b[1] - a[1])
