"""Draws FreeWheel's icon: the wheel of the start screen on asphalt, one spoke yellow.

    python apps/icon.py svg icon.svg
    python apps/icon.py png icon.png 256
    python apps/icon.py png icon.png 1024 0.0977     with room around it, as on macOS

By hand rather than with a drawing library, so that building an app needs none.
"""

from __future__ import annotations

import math
import struct
import sys
import zlib
from pathlib import Path

# In a square of 24, as in `web/index.html`.
ASPHALT, CHALK, YELLOW = (0x1F, 0x23, 0x24), (0xF3, 0xF4, 0xEF), (0xF6, 0xCB, 0x4B)
CORNER = 5.0
CENTRE = 12.0
RIM = 7.6
LINE = 1.7
HUB = 1.7
SPOKES = 5


def _spoke(n: int) -> tuple[float, float]:
    turn = 2 * math.pi * n / SPOKES - math.pi / 2
    return CENTRE + RIM * math.cos(turn), CENTRE + RIM * math.sin(turn)


def _hex(colour: tuple[int, int, int]) -> str:
    return "#" + "".join(f"{part:02x}" for part in colour)


def svg() -> str:
    lines = "".join(
        f'<path stroke="{_hex(YELLOW if n == 0 else CHALK)}" d="M12 12L{x:.2f} {y:.2f}"/>'
        for n in [*range(1, SPOKES), 0]
        for x, y in [_spoke(n)]
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
        f'<rect width="24" height="24" rx="{CORNER}" fill="{_hex(ASPHALT)}"/>'
        f'<g fill="none" stroke-width="{LINE}">{lines}'
        f'<circle cx="12" cy="12" r="{RIM}" stroke="{_hex(CHALK)}"/></g>'
        f'<circle cx="12" cy="12" r="{HUB}" fill="{_hex(CHALK)}"/></svg>\n'
    )


def _to_line(x: float, y: float, end: tuple[float, float]) -> float:
    dx, dy = end[0] - CENTRE, end[1] - CENTRE
    along = ((x - CENTRE) * dx + (y - CENTRE) * dy) / (dx * dx + dy * dy)
    along = min(1.0, max(0.0, along))
    return math.hypot(x - CENTRE - along * dx, y - CENTRE - along * dy)


def png(size: int, room: float = 0.0) -> bytes:
    """`room` is what stays empty at each side, as a share of the size."""
    pixel = 24 / (size * (1 - 2 * room))
    edge = room * size

    def covers(distance: float) -> float:
        """How much of a pixel is inside, by how far its middle is from the edge."""
        return min(1.0, max(0.0, 0.5 - distance / pixel))

    spokes = [_spoke(n) for n in range(SPOKES)]
    rows = bytearray()
    for row in range(size):
        rows.append(0)  # no filter
        for column in range(size):
            x, y = (column + 0.5 - edge) * pixel, (row + 0.5 - edge) * pixel
            colour = ASPHALT
            layers = [(CHALK, _to_line(x, y, end) - LINE / 2) for end in spokes[1:]]
            layers.append((YELLOW, _to_line(x, y, spokes[0]) - LINE / 2))
            from_hub = math.hypot(x - CENTRE, y - CENTRE)
            layers += [(CHALK, abs(from_hub - RIM) - LINE / 2), (CHALK, from_hub - HUB)]
            for over, distance in layers:
                share = covers(distance)
                colour = tuple(a + (b - a) * share for a, b in zip(colour, over, strict=True))
            beside = [max(0.0, abs(v - CENTRE) - (CENTRE - CORNER)) for v in (x, y)]
            alpha = covers(math.hypot(*beside) - CORNER)
            rows += bytes(round(part) for part in (*colour, 255 * alpha))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"".join(
        (
            b"\x89PNG\r\n\x1a\n",
            chunk(b"IHDR", header),
            chunk(b"IDAT", zlib.compress(bytes(rows), 9)),
            chunk(b"IEND", b""),
        )
    )


if __name__ == "__main__":
    kind, path = sys.argv[1], Path(sys.argv[2])
    path.write_bytes(
        svg().encode() if kind == "svg" else png(int(sys.argv[3]), *map(float, sys.argv[4:]))
    )
