import type { TelemetryMessage } from '../net/protocol';
import type { Route } from '../route/route';

/** Time constants, in seconds, of the easing toward each telemetry value. */
const POSITION_TAU = 0.35;
const SPEED_TAU = 0.25;
const CADENCE_TAU = 0.25;
const POWER_TAU = 0.25;

/** A position error beyond this is a restart or a relocation, not drift. */
const TELEPORT_M = 40;
/**
 * Errors are made up no faster than this, in m/s. After a gap in the telemetry
 * the rider closes up over some seconds instead of shooting forward.
 */
const MAX_CORRECTION_MPS = 3;
/** The riding time being off by more than this is another ride, or a gap in the telemetry. */
const ELAPSED_JUMP_S = 1.5;
/** Without a frame for this long, stop assuming the rider keeps moving. */
const STALE_AFTER_S = 1;
/** The two clocks disagreeing by more than this means the backend restarted. */
const CLOCK_RESET_S = 1;
const CLOCK_TAU_FRAMES = 40;
/** A longer frame is a hidden tab or a debugger pause. */
const MAX_FRAME_S = 0.25;

/**
 * The ride at display rate. Telemetry arrives at 20 Hz with network jitter;
 * this advances by speed between frames and eases out the difference to what
 * the backend says, so the rider neither jumps nor rolls backwards.
 *
 * Feed it messages with `receive` and call `update` once per rendered frame.
 */
export class RideState {
  /**
   * Metres along the route. Keeps counting up across laps; pass it to
   * `route.sample`, which wraps.
   */
  position = 0;
  speed = 0;
  cadence = 0;
  power = 0;
  /** Riding time of the ride in progress in seconds, without pauses. 0 without one. */
  elapsed = 0;
  /**
   * What the ride had covered when `position` was 0: whole laps. A page that
   * was opened in the third counts from there.
   */
  lapsBefore = 0;
  /**
   * Goes up when the rider was relocated rather than ridden there. Anything
   * that smooths over time (the camera) should snap when it changes.
   */
  relocations = 0;

  private route: Route | null = null;
  /** Backend position at `latestAt`, on the same unwrapped scale as `position`. */
  private latestPosition = 0;
  private latest: TelemetryMessage | null = null;
  private latestAt = 0;
  /** Smoothed (local clock - backend clock) in seconds. */
  private clockOffset: number | null = null;
  private hasPosition = false;

  setRoute(route: Route): void {
    this.route = route;
    this.position = 0;
    this.latestPosition = 0;
    this.hasPosition = false;
    this.relocations++;
  }

  /** `now` is the local arrival time in seconds, on the clock `update` uses. */
  receive(message: TelemetryMessage, now: number): void {
    const sentAt = message.ts / 1000;
    const offset = now - sentAt;
    if (this.clockOffset === null || Math.abs(offset - this.clockOffset) > CLOCK_RESET_S) {
      this.clockOffset = offset;
    } else {
      this.clockOffset += (offset - this.clockOffset) / CLOCK_TAU_FRAMES;
    }
    // When the frame was sent, on our clock. Using this instead of the arrival
    // time keeps delivery jitter out of the motion.
    this.latestAt = sentAt + this.clockOffset;
    this.latest = message;

    const reported = message.data.route_position_m;
    if (this.route && reported !== null) {
      this.latestPosition = this.unwrap(this.route, reported);
      const error = this.latestPosition - this.position;
      if (!this.hasPosition || Math.abs(error) > TELEPORT_M) {
        this.position = this.latestPosition = reported;
        this.relocations++;
        this.hasPosition = true;
      }
    } else {
      this.latestPosition = this.position;
    }
    // On a road with an end the distance counts on there, but that is no lap.
    this.lapsBefore = this.route?.isLoop ? message.data.distance_m - this.latestPosition : 0;
  }

  update(dt: number, now: number): void {
    const step = Math.min(dt, MAX_FRAME_S);
    const data = this.latest?.data;
    const age = now - this.latestAt;
    const live = data !== undefined && age < STALE_AFTER_S;

    this.speed += ((live ? data.speed_mps : 0) - this.speed) * ease(step, SPEED_TAU);
    this.cadence += ((live ? data.cadence_rpm : 0) - this.cadence) * ease(step, CADENCE_TAU);
    this.power += ((live ? data.power_w : 0) - this.power) * ease(step, POWER_TAU);

    let advance = this.speed * step;
    if (live) {
      const target = this.latestPosition + data.speed_mps * Math.max(age, 0);
      const correction = (target - (this.position + advance)) * ease(step, POSITION_TAU);
      const most = MAX_CORRECTION_MPS * step;
      advance += Math.min(Math.max(correction, -most), most);
    }
    const { session_elapsed_s: elapsed = null, session_state } = data ?? {};
    if (elapsed === null) this.elapsed = 0;
    else {
      const riding = live && session_state === 'riding';
      const target = elapsed + (riding ? Math.max(age, 0) : 0);
      const next = this.elapsed + (riding ? step : 0);
      const error = target - next;
      this.elapsed =
        Math.abs(error) > ELAPSED_JUMP_S
          ? target
          : Math.max(this.elapsed, next + error * ease(step, POSITION_TAU));
    }
    // When ahead of the backend, wait for it instead of reversing.
    this.position += Math.max(advance, 0);
    if (this.route && !this.route.isLoop) {
      this.position = Math.min(this.position, this.route.length);
    }
  }

  /** The lap-counting equivalent of a wrapped position that is nearest to where we are. */
  private unwrap(route: Route, reported: number): number {
    if (!route.isLoop) return reported;
    const lap = route.length;
    return reported + Math.round((this.position - reported) / lap) * lap;
  }
}

function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}
