import type { RouteLoaded, ScreenshotMoment, TelemetryState } from '../net/protocol';

/** Rolling, with the first pedal strokes behind the rider. */
const START_AFTER_S = 10;
/** Somebody who opens the page later than this has missed the start. */
const START_UNTIL_S = 60;
/** Before this, every second is a new top speed. */
const TOP_SPEED_AFTER_S = 45;
const TOP_SPEED_MIN_MPS = 8;
/** A new top speed has to beat the last picture's by this factor. */
const TOP_SPEED_MARGIN = 1.03;
/** The speed has peaked once it hasn't risen for this long. */
const PEAK_AFTER_S = 0.6;
/** A course flatter than this has no highest point worth a picture. */
const MIN_RELIEF_M = 10;
const MIN_STEEPEST_PCT = 3;
const STEEP_STRETCH_M = 100;
/** Closer together than this, two places give the same picture. */
const MIN_APART_M = 150;
/** Further than this between two messages, the rider was moved, not riding. */
const MAX_STEP_M = 100;

export interface Places {
  highest: { position: number; elevation: number } | null;
  steepest: { position: number; gradientPct: number } | null;
}

/** Where on the course the scenery deserves a picture. */
export function findPlaces({ points }: Pick<RouteLoaded, 'points'>): Places {
  let top = points[0]!;
  let low = points[0]!;
  let steepest: Places['steepest'] = null;
  let from = 0;
  for (const [i, point] of points.entries()) {
    if (point.elevation_m > top.elevation_m) top = point;
    if (point.elevation_m < low.elevation_m) low = point;
    while (from + 1 < i && point.distance_m - points[from + 1]!.distance_m >= STEEP_STRETCH_M) {
      from++;
    }
    const start = points[from]!;
    const length = point.distance_m - start.distance_m;
    if (length < STEEP_STRETCH_M) continue;
    const gradientPct = ((point.elevation_m - start.elevation_m) / length) * 100;
    if (gradientPct >= Math.max(MIN_STEEPEST_PCT, steepest?.gradientPct ?? 0)) {
      steepest = { position: start.distance_m + length / 2, gradientPct };
    }
  }
  const highest =
    top.elevation_m - low.elevation_m >= MIN_RELIEF_M
      ? { position: top.distance_m, elevation: top.elevation_m }
      : null;
  if (steepest && highest && Math.abs(steepest.position - highest.position) < MIN_APART_M) {
    steepest = null;
  }
  return { highest, steepest };
}

/**
 * Says when to take a picture. Feed it every telemetry message; it answers
 * with the moment that has just come, if any. The finish isn't among them: it
 * is known only once the ride is over, from `session.summary`.
 */
export class PhotoMoments {
  private places: Places = { highest: null, steepest: null };
  private rideId: string | null = null;
  private taken = new Set<ScreenshotMoment>();
  private position: number | null = null;
  private peak = { speed: 0, at: 0 };
  private photographedSpeed = 0;

  /** `null` in a free ride, where the course is only scenery. */
  setRoute(route: Pick<RouteLoaded, 'points'> | null): void {
    this.places = route ? findPlaces(route) : { highest: null, steepest: null };
    this.position = null;
  }

  observe(t: TelemetryState): Exclude<ScreenshotMoment, 'finish'> | null {
    if (t.ride_id !== this.rideId) {
      this.rideId = t.ride_id;
      this.taken = new Set();
      this.position = null;
      this.peak = { speed: 0, at: 0 };
      this.photographedSpeed = 0;
    }
    if (t.ride_id === null || t.session_state !== 'riding') return null;
    const elapsed = t.session_elapsed_s ?? 0;
    const before = this.position;
    this.position = t.route_position_m;

    if (elapsed >= START_AFTER_S && elapsed < START_UNTIL_S && t.speed_mps > 3) {
      if (this.first('start')) return 'start';
    }
    const passed = (place: { position: number } | null) =>
      place !== null &&
      before !== null &&
      t.route_position_m !== null &&
      before < place.position &&
      place.position <= t.route_position_m &&
      t.route_position_m - before < MAX_STEP_M;
    if (passed(this.places.highest) && this.first('highest')) return 'highest';
    if (passed(this.places.steepest) && this.first('steepest')) return 'steepest';

    if (t.speed_mps > this.peak.speed) this.peak = { speed: t.speed_mps, at: elapsed };
    if (
      elapsed >= TOP_SPEED_AFTER_S &&
      elapsed - this.peak.at >= PEAK_AFTER_S &&
      this.peak.speed >= TOP_SPEED_MIN_MPS &&
      this.peak.speed > this.photographedSpeed * TOP_SPEED_MARGIN &&
      // A peak from before the wait is long over.
      t.speed_mps > this.peak.speed * 0.97
    ) {
      this.photographedSpeed = this.peak.speed;
      return 'top_speed';
    }
    return null;
  }

  private first(moment: ScreenshotMoment): boolean {
    if (this.taken.has(moment)) return false;
    this.taken.add(moment);
    return true;
  }
}
