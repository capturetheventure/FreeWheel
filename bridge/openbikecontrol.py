"""OpenBikeControl: the bytes a remote and a training app exchange.

Spec: https://github.com/OpenBikeControl/openbikecontrol-protocol (PROTOCOL.md
and MDNS.md, read in December 2026). Pure bytes in / bytes out — the connection
lives in `bridge.remote`.

    remote → app   0x01 [button, state] ...       button presses and releases
                   0x02 battery connected         status, not used here
    app → remote   0x04 version id app-version buttons   who we are and which
                                                  buttons we can use

A message has no length and no end marker, and over TCP two of them can arrive
glued together, because a remote writes press and release right after each other.
`split_messages` takes them apart again.
"""

from __future__ import annotations

from typing import Literal

BUTTON_STATE = 0x01
DEVICE_STATUS = 0x02
APP_INFO = 0x04

RELEASED = 0
PRESSED = 1  # higher values are positions of analog inputs

_STATUS_LENGTH = 3

Button = Literal[
    "harder", "easier", "pause", "resume", "mode",
    "up", "down", "left", "right", "select", "back", "menu",
    "steer_left", "steer_right",
]  # fmt: skip

# What goes on for as long as it is held. Of all others only the press counts.
HELD: frozenset[Button] = frozenset({"steer_left", "steer_right"})

# Every button we announce, which decides what BikeControl offers and sends.
BUTTONS: dict[int, Button] = {
    0x01: "harder",  # shift up
    0x02: "easier",  # shift down
    0x10: "up",
    0x11: "down",
    0x12: "left",
    0x13: "right",
    0x14: "select",
    0x15: "back",
    0x16: "menu",
    # Nobody steers here: these turn the camera. A Zwift Click's left and right are
    # set to them by default, so on a screen with buttons they do what left and right do.
    0x18: "steer_left",
    0x19: "steer_right",
    0x30: "harder",  # increase difficulty
    0x31: "easier",  # decrease difficulty
    # BikeControl's one button for both is called "Pause/Resume".
    0x33: "pause",
    0x34: "resume",
    0x38: "mode",
}


def app_info(app_id: str, version: str) -> bytes:
    def text(value: str) -> bytes:
        raw = value.encode()[:32]
        return bytes([len(raw)]) + raw

    return bytes([APP_INFO, 1]) + text(app_id) + text(version) + bytes([len(BUTTONS), *BUTTONS])


def pressed(message: bytes) -> list[Button]:
    """What was pressed. Each once: a remote may send several IDs for one press,
    so that every app finds one it knows."""
    if not message or message[0] != BUTTON_STATE:
        return []
    pairs = zip(message[1::2], message[2::2], strict=False)
    names = [BUTTONS[id_] for id_, state in pairs if state == PRESSED and id_ in BUTTONS]
    # Steering does all that left and right do.
    covered = {name.removeprefix("steer_") for name in names if name in HELD}
    return [name for name in dict.fromkeys(names) if name not in covered]


def released(message: bytes) -> list[Button]:
    """Which of the buttons in `HELD` were let go."""
    if not message or message[0] != BUTTON_STATE:
        return []
    pairs = zip(message[1::2], message[2::2], strict=False)
    return [BUTTONS[id_] for id_, state in pairs if state == RELEASED and BUTTONS.get(id_) in HELD]


def split_messages(chunk: bytes) -> list[bytes]:
    """The messages in `chunk`, leaving out what isn't one.

    Several ways to cut can be possible. The right one is taken to be the one
    with the fewest messages, given that no button has ID 0 and that no message
    reports the same button twice. The second rule is what separates a press
    from its release. A button that is neither pressed nor released is less likely
    than a message more: that is how a battery level between two presses looks."""
    # best[i]: (cost, messages) for chunk[i:]
    best: list[tuple[int, list[bytes]]] = [(0, [])] * (len(chunk) + 1)
    for start in range(len(chunk) - 1, -1, -1):
        # Giving up on the rest is worse than any way to understand it.
        options = [((len(chunk) - start) * 1000, [])]
        for end in _possible_ends(chunk, start):
            cost, rest = best[end]
            message = chunk[start:end]
            halfway = sum(state > PRESSED for state in message[2::2])
            unlikely = 10 * halfway if message[0] == BUTTON_STATE else 0
            options.append((cost + 1 + unlikely, [message, *rest]))
        best[start] = min(options, key=lambda option: option[0])
    return best[0][1]


def _possible_ends(chunk: bytes, start: int) -> list[int]:
    if chunk[start] == DEVICE_STATUS:
        end = start + _STATUS_LENGTH
        return [end] if end <= len(chunk) else []
    if chunk[start] != BUTTON_STATE:
        return []
    ends: list[int] = []
    seen: set[int] = set()
    for i in range(start + 1, len(chunk) - 1, 2):
        button = chunk[i]
        if button == 0 or button in seen:
            break
        seen.add(button)
        ends.append(i + 2)
    return ends
