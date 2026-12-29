"""Pauses the ride when the rider stops pedalling, and goes on when they pedal.

**Stopped** means that neither the cranks turn nor any power arrives, for
`STOP_S`. The flywheel doesn't count: on a trainer it runs on for a long time
under a rider who has got off. One reading of zero, or a trainer that has gone
silent, isn't a stop. Silence says nothing about the legs, and the ride goes on
as it does whenever a connection drops.

**Coasting** isn't stopped. Where the road carries the rider, not pedalling is
part of riding: on a descent, over the last metres before one, and as long as
they are fast, as in the run-out. Everywhere else a rider who stops pedalling only
rolls out. ERG makes no difference, because many leave it on for the way down. Only
in a workout nothing carries them, whatever the road does: its clock runs, and the
target is there to be pedalled.

**Who paused it matters.** Only a pause made here ends by itself. One the rider
asked for lasts until they resume it. Starting or resuming by hand gives them
`GRACE_S` to get going.

No asyncio here.
"""

from __future__ import annotations

import time
from collections.abc import Callable

from bridge.session import RideSession
from bridge.state import FusedState

# Long enough for a drink, a stretch or a look at the phone.
STOP_S = 10.0
# Not at the first touch of a pedal: riders also turn them to get off.
GO_S = 1.0
GRACE_S = 10.0

# Trainers may report a few watts, and pods a last slow turn, with nobody on the
# pedals. Between these and the ones below nothing changes.
STOPPED_RPM = 5.0
STOPPED_W = 10.0
PEDALLING_RPM = 20.0
PEDALLING_W = 20.0

# From here on the road is steeper than what rolling and slow air take away.
DESCENT_PCT = -1.0
AHEAD_S = 5.0
FAST_MPS = 30 / 3.6
ROLLING_MPS = 1.0


class AutoPause:
    def __init__(
        self, state: FusedState, session: RideSession, has_target: Callable[[], bool]
    ) -> None:
        """`has_target`: a workout says what to pedal right now."""
        self.enabled = True
        self._state = state
        self._session = session
        self._has_target = has_target
        self._was_riding = False
        self._not_before = 0.0
        self._stopped_since: float | None = None
        self._pedalling_since: float | None = None

    def tick(self, *, now: float | None = None) -> bool:
        """Call after every `FusedState.advance`. Returns whether it has paused
        the ride or let it go on."""
        now = time.monotonic() if now is None else now
        power_w, cadence_rpm = self._state.effort(now)
        still = power_w is not None and power_w < STOPPED_W and cadence_rpm < STOPPED_RPM
        pedalling = (power_w or 0) >= PEDALLING_W or cadence_rpm >= PEDALLING_RPM
        self._stopped_since = _since(self._stopped_since, still and not self._carried(), now)
        self._pedalling_since = _since(self._pedalling_since, pedalling, now)

        riding = self._session.state == "riding"
        if riding and not self._was_riding:
            self._not_before = now + GRACE_S
        self._was_riding = riding

        if not self.enabled:
            if self._session.auto_paused:
                self._session.pause()  # nothing would end it any more, so it is theirs
            return False
        if riding and now >= self._not_before and _lasts(self._stopped_since, STOP_S, now):
            self._session.pause(auto=True, now=now)
            self._was_riding = False
            return True
        if self._session.auto_paused and _lasts(self._pedalling_since, GO_S, now):
            self._session.resume()
            self._was_riding = True
            return True
        return False

    def _carried(self) -> bool:
        speed_mps = self._state.speed_mps
        if self._has_target() or speed_mps < ROLLING_MPS:
            return False
        if speed_mps > FAST_MPS:
            return True
        return self._state.lowest_gradient_pct(speed_mps * AHEAD_S) <= DESCENT_PCT


def _since(since: float | None, true: bool, now: float) -> float | None:
    if not true:
        return None
    return now if since is None else since


def _lasts(since: float | None, seconds: float, now: float) -> bool:
    return since is not None and now - since >= seconds
