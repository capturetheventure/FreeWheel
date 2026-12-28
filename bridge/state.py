"""Fused telemetry state — the bridge's authoritative view of "where the rider is right now".

`FusedState` consumes raw readings from `sensors.ble.stream` (one reading per
BLE notification, tagged with `service` and `address`) and merges them into a
single `telemetry.state` payload. The merge respects per-field source priority:

    cadence_rpm: CSC dedicated sensor  >  crank turns that a power meter counts
                                       >  FTMS trainer (whichever is fresh)
    power_w:     CPS power meter       >  FTMS trainer (when CPS is fresh)
    speed_mps:   simulated by `physics` from the fused power and gradient
    hr_bpm:      Heart Rate strap      (only source)

So a value never comes from two sources at once, and nothing is added up: a trainer
that also sends Cycling Power, or a power meter next to it, replaces the trainer's
figure.

"Fresh" means the preferred source updated within `STALE_S` seconds, or a little more
for one that has a slower rhythm of its own (`_Source`). After that
we fall back to the trainer's value. This handles the common case where a
budget trainer announces a cadence field but reports `0` because it has no real
cadence sensor — the dedicated cadence pod always wins as long as it's alive.

The trainer's own speed reading is ignored: it is the flywheel's speed, which
knows nothing about the rider's mass, the slope or the air.

Why state lives here, not in `server.py`:
    Keeping the merge logic in a plain Python class (no asyncio, no I/O) makes
    it deterministically testable. The server is a thin shell around it.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field, replace

from physics import RideParams, advance
from routes import Route

# Window for "preferred source is fresh". Cadence sensors typically tick at
# 1-2 Hz, so 2 s gives a comfortable margin before we fall back.
STALE_S = 2.0

# Window for "any source has updated this field". After this, the value
# decays to 0 in snapshot(). This handles two stuck-value cases:
#   1. CSC keeps notifying with the same crank-event-time after you stop
#      pedaling, so the parser returns rpm=null, so ingest() doesn't update
#      anything — cadence would otherwise sit at the last good value forever.
#   2. A trainer's BLE link drops silently. Without decay, power would be
#      frozen at whatever the last packet said.
# Speed is simulated, so it doesn't decay: once power does, the rider coasts.
DECAY_S = 3.0

# After this long without a strap reading the heart rate is unknown (None, not
# 0: the rider's heart didn't stop). Longer than DECAY_S because it changes
# slowly, so the last value stays about right over a short dropout.
HR_LOST_S = 10.0

# If this much time passes between two advance() calls, nobody was running the
# ride (the laptop slept, a debugger paused us), so the gap isn't ridden at
# all. Normal ticks are 0.05 s apart; this leaves room for a stalled one.
MAX_ADVANCE_GAP_S = 1.0


# Below both of these nobody is riding, whatever a trainer makes of it.
IDLE_W = 10.0
CREEPING_RPM = 40.0

# A sensor that only speaks every few seconds is given this many times its own
# rhythm before it counts as silent, but no more than so many seconds.
RHYTHM_TOLERANCE = 2.5
MAX_PATIENCE_S = 8.0


@dataclass
class _Source:
    """When something was last heard, and how often it usually is."""

    at: float | None = None
    _gaps: tuple[float, float] = (0.0, 0.0)

    def heard(self, now: float) -> None:
        if self.at is not None:
            self._gaps = (self._gaps[1], now - self.at)
        self.at = now

    def silent(self, now: float, after_s: float) -> bool:
        # The shorter of two, so that a single dropout isn't taken for a rhythm.
        rhythm_s = min(MAX_PATIENCE_S, RHYTHM_TOLERANCE * min(self._gaps))
        return self.at is None or now - self.at > max(after_s, rhythm_s)


@dataclass
class FusedState:
    # Last-known telemetry values. Defaults match an idle trainer: zero
    # everything, no HR. The protocol requires non-null floats for these
    # fields; HR is the only one allowed to be None.
    power_w: float = 0.0
    cadence_rpm: float = 0.0
    speed_mps: float = 0.0
    hr_bpm: int | None = None
    distance_m: float = 0.0

    # The course being ridden; None is a free ride on an endless road.
    route: Route | None = None

    # What the client last asked for. Only in force without a route — read
    # `gradient_pct` for the gradient that applies.
    _client_gradient_pct: float = 0.0

    # Masses and drag for the simulation; session_start() sets the masses.
    ride_params: RideParams = field(default_factory=RideParams)

    # The preferred sources of cadence and power, which keep the others out while
    # they are fresh.
    _cadence_csc: _Source = field(default_factory=_Source)
    _cadence_crank: _Source = field(default_factory=_Source)
    _power_cps: _Source = field(default_factory=_Source)

    # "Any source updated this field" — used by the decay logic in snapshot().
    # Distinct from the ones above because those gate priority, while these gate
    # "did anything fresh touch this number at all".
    _cadence_any: _Source = field(default_factory=_Source)
    _power_any: _Source = field(default_factory=_Source)
    _hr_at: float | None = None

    # A paused ride stands still; sensor values keep updating.
    paused: bool = False
    # Time simulated since session_start(), i.e. without pauses and gaps.
    ride_time_s: float = 0.0

    # Time the ride has been simulated up to. None until the first advance().
    _advanced_at: float | None = None

    # ---- ingestion -------------------------------------------------------

    def ingest(self, reading: dict, now: float | None = None) -> None:
        """Merge one sensor reading. `reading` is the dict shape that
        `sensors.ble.stream` emits (parsed dataclass + address + service)."""
        if now is None:
            now = time.monotonic()

        service = reading.get("service")
        if service == "hr":
            bpm = reading.get("bpm")
            if bpm is not None:
                # Straps report 0 when they have lost contact with the skin.
                self.hr_bpm = int(bpm) or None
                self._hr_at = now
            return

        if service == "cadence":
            rpm = reading.get("rpm")
            if rpm is not None:
                self.cadence_rpm = float(rpm)
                self._cadence_csc.heard(now)
                self._cadence_any.heard(now)
            return

        if service == "power":
            power = reading.get("instantaneous_power_w")
            if power is not None:
                self.power_w = float(power)
                self._power_cps.heard(now)
                self._power_any.heard(now)
            rpm = reading.get("rpm")  # of a meter that counts the cranks' turns
            if rpm is not None and self._cadence_csc.silent(now, STALE_S):
                self.cadence_rpm = float(rpm)
                self._cadence_crank.heard(now)
                self._cadence_any.heard(now)
            return

        if service == "trainer":
            # Cadence from trainer: accept whenever nothing better is
            # fresh — including 0, which is the trainer's honest answer
            # when you stop pedaling. Budget trainers that never measure
            # cadence in the first place will sit at 0 forever, which is
            # the right answer for them too.
            cadence = reading.get("instantaneous_cadence_rpm")
            better = (self._cadence_csc, self._cadence_crank)
            if cadence is not None and all(source.silent(now, STALE_S) for source in better):
                self.cadence_rpm = float(cadence)
                self._cadence_any.heard(now)

            # Power from trainer: only if CPS isn't fresh.
            power = reading.get("instantaneous_power_w")
            if power is not None and self._power_cps.silent(now, STALE_S):
                self.power_w = float(power)
                self._power_any.heard(now)
            return

        # Unknown service — ignore. (We could log; bridge layer does that.)

    # ---- course ---------------------------------------------------------

    # Both are derived from `distance_m` on every read instead of being
    # stored, so they are right no matter who moves the rider, and nobody has
    # to remember to update them.

    @property
    def gradient_pct(self) -> float:
        """The gradient under the rider: the route's, or in a free ride the
        one the client set."""
        if self.route is None:
            return self._client_gradient_pct
        return self.route.at(self.distance_m).gradient_pct

    @property
    def route_position_m(self) -> float | None:
        """Where on the route the rider is. A ride starts at the route's first
        point, wraps on a loop, and stays at the end of a route that isn't one
        (while `distance_m` keeps counting)."""
        if self.route is None:
            return None
        return self.route.at(self.distance_m).distance_m

    def lowest_gradient_pct(self, ahead_m: float) -> float:
        """The least steep, or steepest downhill, gradient from here to `ahead_m` on."""
        if self.route is None:
            return self.gradient_pct
        steps = range(int(ahead_m // 10) + 1)
        return min(self.route.at(self.distance_m + 10 * i).gradient_pct for i in steps)

    # ---- control --------------------------------------------------------

    def set_gradient(self, gradient_pct: float) -> None:
        """Apply `control.set_resistance` mode=sim from the client. With a
        route loaded this has no effect: the road decides how steep it is."""
        self._client_gradient_pct = float(gradient_pct)

    def change_route(self, route: Route | None) -> None:
        """Put the rider at the start of another course, or of a free ride.

        Standing still, unlike in `session_start`: the speed belonged to the old
        road. A free ride begins on the flat, because the last gradient a client
        sent may be from long ago, when a route kept it out of force."""
        self.route = route
        self.distance_m = 0.0
        self.speed_mps = 0.0
        self._client_gradient_pct = 0.0

    def session_start(
        self, rider_mass_kg: float | None = None, bike_mass_kg: float | None = None
    ) -> None:
        """Reset per-session counters and apply the masses that were given.
        `bridge.session` decides when this may happen, and records the ride.

        Speed carries over: a client that reconnects mid-ride and starts a new
        session shouldn't slam the rider to a halt."""
        self.distance_m = 0.0
        self.ride_time_s = 0.0
        self.paused = False
        if rider_mass_kg is not None:
            self.ride_params = replace(self.ride_params, rider_mass_kg=rider_mass_kg)
        if bike_mass_kg is not None:
            self.ride_params = replace(self.ride_params, bike_mass_kg=bike_mass_kg)

    # ---- simulation -----------------------------------------------------

    def advance(self, now: float | None = None) -> None:
        """Simulate the ride from the previous call up to `now`.

        Works on elapsed time, so the call rate doesn't affect the result.
        The first call only sets the starting point."""
        if now is None:
            now = time.monotonic()
        previous, self._advanced_at = self._advanced_at, now

        # The ride clock. Returning at this point freezes the ride, speed
        # included, and because `_advanced_at` has already moved on, resuming
        # doesn't make up for the time spent paused.
        if self.paused or previous is None or now - previous > MAX_ADVANCE_GAP_S:
            return
        self.ride_time_s += now - previous

        gradient_pct = self.gradient_pct
        step = advance(
            self.speed_mps,
            self._current_power(now),
            gradient_pct,
            now - previous,
            self.ride_params,
        )
        self.speed_mps = step.speed_mps
        # The simulation measures along the road surface; routes, like maps
        # and GPX, measure horizontally. `distance_m` is the horizontal one so
        # that it is directly a position on the route — on a 10 % climb the
        # two differ by 0.5 %.
        self.distance_m += step.distance_m * _horizontal_fraction(gradient_pct)

    # ---- output ---------------------------------------------------------

    def snapshot(self, now_ms: int, now_s: float | None = None) -> dict:
        """Build the dict body of a `telemetry.state` message.

        Power and cadence decay to 0 if no source has updated them in the last
        DECAY_S seconds — see the module-level comment for why — and heart
        rate to None after HR_LOST_S. Speed and distance are as of the last
        advance()."""
        if now_s is None:
            now_s = time.monotonic()
        return {
            "power_w": self._current_power(now_s),
            "cadence_rpm": self._current_cadence(now_s),
            # The speed to resume at is kept, but nobody is moving right now.
            "speed_mps": 0.0 if self.paused else self.speed_mps,
            "hr_bpm": self._current_hr(now_s),
            "distance_m": self.distance_m,
            "gradient_pct": self.gradient_pct,
            "route_position_m": self.route_position_m,
            "timestamp_ms": now_ms,
        }

    def effort(self, now_s: float) -> tuple[float | None, float]:
        """Power and cadence, for telling whether the rider pedals. Unlike in
        `snapshot`, power that hasn't been reported for a moment is None: a
        sensor gone silent doesn't mean that the legs have stopped.

        A slow cadence without power is none if only the trainer says so: the Van
        Rysel D100 has been seen to report about 30 rpm whatever the rider does."""
        known = not self._power_any.silent(now_s, STALE_S)
        cadence_rpm = self._current_cadence(now_s)
        sensors = (self._cadence_csc, self._cadence_crank)
        if known and self.power_w < IDLE_W and cadence_rpm < CREEPING_RPM:
            if all(source.silent(now_s, STALE_S) for source in sensors):
                cadence_rpm = 0.0
        return self.power_w if known else None, cadence_rpm

    # ---- internals ------------------------------------------------------

    def _current_power(self, now_s: float) -> float:
        return 0.0 if self._power_any.silent(now_s, DECAY_S) else self.power_w

    def _current_cadence(self, now_s: float) -> float:
        return 0.0 if self._cadence_any.silent(now_s, DECAY_S) else self.cadence_rpm

    def _current_hr(self, now_s: float) -> int | None:
        lost = self._hr_at is None or now_s - self._hr_at > HR_LOST_S
        return None if lost else self.hr_bpm


def _horizontal_fraction(gradient_pct: float) -> float:
    """Horizontal metres covered per metre ridden along a slope."""
    return math.cos(math.atan(gradient_pct / 100.0))
