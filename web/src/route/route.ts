import type { BiomeName, RouteLoaded } from '../net/protocol';
import { roundCorners } from './corners';
import { findMeetings, givesWay, junctions, levelled, onFirst, type Crossing } from './crossings';
import { firstPass, onOldLine, towards, type Retrace } from './retrace';

export interface RouteSample {
  /** Metres east of the start. */
  east: number;
  /** Metres north of the start. */
  north: number;
  elevation: number;
  /** Direction of travel, radians clockwise from north. */
  heading: number;
  /** Rise over run: 0.05 is a 5 % climb. */
  gradient: number;
}

/** Closer to the old line than this, a route needs no road of its own, metres. */
const SAME_LINE = 0.3;
const SAME_HEIGHT = 0.03;

/** Squared plan speed below which the curve has no usable direction. */
const STANDSTILL = 1e-6;

/**
 * A route as a smooth curve through the backend's points, parametrised by
 * distance. Each axis is a cubic Hermite spline, so position, heading and
 * gradient are all continuous and the camera never sees a kink.
 *
 * Plan position uses three-point tangents. Elevation uses monotone tangents
 * (Fritsch-Butland): the road never dips below or rises above the surveyed
 * points, which would invent climbs that aren't in the data.
 */
export class Route {
  readonly id: string;
  readonly name: string;
  readonly length: number;
  readonly isLoop: boolean;
  readonly biome: BiomeName;
  /** Where it uses a road again; see `asOneRoad`. In order, and none unless asked for. */
  retraces: readonly Retrace[] = [];

  /** Where it crosses a road of its own at the same height; see `meetItself`. In order. */
  crossings: readonly Crossing[] = [];

  private readonly s: Float64Array;
  private east: Spline;
  private north: Spline;
  private elevation: Spline;

  constructor(data: RouteLoaded) {
    const points = data.points.map((p) => ({ ...p }));
    this.id = data.id;
    this.name = data.name;
    this.isLoop = data.is_loop;
    this.biome = data.biome ?? 'countryside';

    const first = points[0]!;
    const last = points.at(-1)!;
    if (data.is_loop) {
      // The backend repeats a loop's first point at the end. Don't depend on
      // it: add the closing point if it's missing...
      if (data.total_distance_m - last.distance_m > 1) {
        points.push({ ...first, distance_m: data.total_distance_m });
      } else {
        // ...and if it's there but off (GPS), spread the error over the lap so
        // the road closes.
        const dx = first.x_m - last.x_m;
        const dy = first.y_m - last.y_m;
        const dz = first.elevation_m - last.elevation_m;
        const end = last.distance_m;
        for (const p of points) {
          const t = p.distance_m / end;
          p.x_m += dx * t;
          p.y_m += dy * t;
          p.elevation_m += dz * t;
        }
      }
    }
    this.length = points.at(-1)!.distance_m;

    this.s = Float64Array.from(points, (p) => p.distance_m);
    this.east = plan(this.s, Float64Array.from(points, (p) => p.x_m), this.isLoop);
    this.north = plan(this.s, Float64Array.from(points, (p) => p.y_m), this.isLoop);
    this.elevation = monotone(
      this.s,
      Float64Array.from(points, (p) => p.elevation_m),
      this.isLoop,
    );
  }

  /** Rounds off corners that are too sharp for a road. For the scenery, as `asOneRoad`. */
  roundCorners(): void {
    const [x, y] = [this.east.y.slice(), this.north.y.slice()];
    roundCorners(x, y, this.isLoop);
    this.east = plan(this.s, x, this.isLoop);
    this.north = plan(this.s, y, this.isLoop);
  }

  /**
   * Has roads that cross at about the same height meet at one height, and the
   * later one flatten out to pass over the first. For the scenery, too.
   */
  meetItself(): void {
    const meetings = findMeetings(this);
    if (meetings.length === 0) return;
    const raise = levelled(this, this.s, meetings);
    this.elevation = monotone(this.s, this.elevation.y.map((z, i) => z + raise[i]!), this.isLoop);
    // One after the other: the first road may give way itself, close by.
    for (const { first, at, before, after, reach } of junctions(this, meetings)) {
      const { east, north, elevation, heading, gradient } = this.sample(first);
      this.crossings = [...this.crossings, { at, first, east, north, elevation, heading, gradient, before, after, reach }];
    }
  }

  /** The crossing with an older road that a place on the route is at or next to. */
  crossingAt(distance: number): Crossing | null {
    const { crossings } = this;
    if (crossings.length === 0) return null;
    const d = this.wrap(distance);
    let lo = 0;
    let hi = crossings.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (crossings[mid]!.at < d) lo = mid + 1;
      else hi = mid;
    }
    // The nearest is one of the two around it, on a loop also over the end of the lap.
    const around = (i: number) => crossings[this.isLoop ? (i + crossings.length) % crossings.length : i];
    let best: Crossing | null = null;
    let nearest = Infinity;
    for (const crossing of [around(lo - 1), around(lo)]) {
      if (!crossing) continue;
      const past = this.past(crossing, d);
      if (past <= -crossing.before || past >= crossing.after || Math.abs(past) >= nearest) continue;
      nearest = Math.abs(past);
      best = crossing;
    }
    return best;
  }

  /** Metres from a crossing on to a place on the route, negative before it. */
  past({ at }: Crossing, distance: number): number {
    const off = this.wrap(distance) - at;
    if (!this.isLoop || Math.abs(off) <= this.length / 2) return off;
    return off - Math.sign(off) * this.length;
  }

  /** Maps any distance onto the route: wraps on loops, stops at the ends otherwise. */
  wrap(distance: number): number {
    if (!this.isLoop) return Math.min(Math.max(distance, 0), this.length);
    const wrapped = distance % this.length;
    return wrapped < 0 ? wrapped + this.length : wrapped;
  }

  /**
   * Position, heading and gradient at a distance. Loops wrap. Before the start
   * and past the end of other routes the road continues straight, so there is
   * something to stand on behind the start line.
   *
   * Pass `out` to avoid allocating in per-frame code.
   */
  sample(distance: number, out: RouteSample = emptySample()): RouteSample {
    const d = this.wrap(distance);
    this.surveyed(d, out);
    const again = this.retraceAt(d);
    let share = 0;
    if (again) {
      const old = this.firstTime(firstPass(again, d), d);
      share = onOldLine(again, d);
      out.east += (old.east - out.east) * share;
      out.north += (old.north - out.north) * share;
      out.elevation += (old.elevation - out.elevation) * share;
      out.gradient += ((again.turned ? -old.gradient : old.gradient) - out.gradient) * share;
      out.heading = towards(out.heading, old.heading + (again.turned ? Math.PI : 0), share);
    }
    const crossing = this.crossingAt(d);
    if (crossing) giveWay(crossing, this.past(crossing, d), out, 1 - share);

    if (!this.isLoop && d !== distance) {
      const beyond = distance - d;
      out.east += Math.sin(out.heading) * beyond;
      out.north += Math.cos(out.heading) * beyond;
      out.elevation += out.gradient * beyond;
    }
    return out;
  }

  /**
   * Where there is a road already from the first time the route came by: that
   * distance, and whether it now runs the other way. `null` where it is new.
   */
  before(distance: number): { at: number; turned: boolean } | null {
    const d = this.wrap(distance);
    const again = this.retraceAt(d);
    if (!again) return null;
    const at = firstPass(again, d);
    if (onOldLine(again, d) < 1) {
      // Where the rider is: on the way over, the road may be giving way to a third one.
      const here = this.sample(d, scratchA);
      const old = this.firstTime(at, d);
      if (Math.hypot(here.east - old.east, here.north - old.north) > SAME_LINE) return null;
      if (Math.abs(here.elevation - old.elevation) > SAME_HEIGHT) return null;
    }
    // On an earlier lap's way over, which ends on the line of the first.
    const older = at < d - 1 ? this.before(at) : null;
    return older ? { at: older.at, turned: older.turned !== again.turned } : { at, turned: again.turned };
  }

  /** The road as it was built the first time the route came by, with all that it gave way to then. */
  private firstTime(d: number, now: number): RouteSample {
    // On an earlier lap's way over to the line of the first. Where a route turns round, it is its own.
    if (d < now - 1 && this.retraceAt(d)) return this.sample(d);
    const old = this.surveyed(d, scratchOld);
    const crossing = this.crossingAt(d);
    if (crossing) giveWay(crossing, this.past(crossing, d), old, 1);
    return old;
  }

  private retraceAt(d: number): Retrace | undefined {
    return this.retraces.find(({ from, to }) => d >= from && d <= to);
  }

  /** The curve through the points as they are, on the route. */
  private surveyed(d: number, out: RouteSample): RouteSample {
    const i = this.segment(d);
    const s0 = this.s[i]!;
    const h = this.s[i + 1]! - s0;
    const t = (d - s0) / h;

    out.east = value(this.east, i, h, t);
    out.north = value(this.north, i, h, t);
    out.elevation = value(this.elevation, i, h, t);
    out.gradient = slope(this.elevation, i, h, t);

    let de = slope(this.east, i, h, t);
    let dn = slope(this.north, i, h, t);
    if (de * de + dn * dn < STANDSTILL) {
      // The curve stands still here (an out-and-back's turning point): use the
      // direction of the segment, which is always defined enough to face.
      de = this.east.y[i + 1]! - this.east.y[i]!;
      dn = this.north.y[i + 1]! - this.north.y[i]!;
    }
    out.heading = Math.atan2(de, dn);
    return out;
  }

  /** Change of heading per metre; positive turns right. */
  curvature(distance: number): number {
    const halfSpan = 3;
    const before = this.sample(distance - halfSpan, scratchA).heading;
    const after = this.sample(distance + halfSpan, scratchB).heading;
    return angleDelta(before, after) / (2 * halfSpan);
  }

  private segment(d: number): number {
    let lo = 0;
    let hi = this.s.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.s[mid]! <= d) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/** On the last metres before a crossing, the road comes to the height and slope of the one that it crosses, as far as `most`. */
function giveWay(crossing: Crossing, past: number, out: RouteSample, most: number): void {
  const { along, across } = onFirst(crossing, out.east, out.north);
  const { share, slope, fade } = givesWay(crossing, across, past);
  if (share === 0) return;
  const turned = out.heading - crossing.heading;
  const off = crossing.elevation + crossing.gradient * along - out.elevation;
  out.elevation += most * share * off;
  out.gradient +=
    most * (share * (crossing.gradient * Math.cos(turned) - out.gradient) + (slope * Math.sin(turned) + fade) * off);
}

/** Shortest signed turn from angle `a` to angle `b`, in (-pi, pi]. */
export function angleDelta(a: number, b: number): number {
  const d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) return d - 2 * Math.PI;
  if (d <= -Math.PI) return d + 2 * Math.PI;
  return d;
}

export function emptySample(): RouteSample {
  return { east: 0, north: 0, elevation: 0, heading: 0, gradient: 0 };
}

const scratchA = emptySample();
const scratchB = emptySample();
const scratchOld = emptySample();

// --- Cubic Hermite splines over shared knots ---------------------------------

interface Spline {
  y: Float64Array;
  /** Tangent at each knot, dy/ds. */
  m: Float64Array;
}

function value({ y, m }: Spline, i: number, h: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * y[i]! +
    (t3 - 2 * t2 + t) * h * m[i]! +
    (-2 * t3 + 3 * t2) * y[i + 1]! +
    (t3 - t2) * h * m[i + 1]!
  );
}

function slope({ y, m }: Spline, i: number, h: number, t: number): number {
  const t2 = t * t;
  return (
    ((6 * t2 - 6 * t) * (y[i]! - y[i + 1]!)) / h +
    (3 * t2 - 4 * t + 1) * m[i]! +
    (3 * t2 - 2 * t) * m[i + 1]!
  );
}

type Tangent = (h0: number, h1: number, d0: number, d1: number) => number;

function plan(s: Float64Array, y: Float64Array, loop: boolean): Spline {
  // Slope at the knot of the parabola through it and its neighbours.
  return spline(s, y, loop, (h0, h1, d0, d1) => (d0 * h1 + d1 * h0) / (h0 + h1));
}

function monotone(s: Float64Array, y: Float64Array, loop: boolean): Spline {
  return spline(s, y, loop, (h0, h1, d0, d1) => {
    if (d0 * d1 <= 0) return 0; // a summit, a dip or a flat: level at the knot
    const w0 = 2 * h1 + h0;
    const w1 = h1 + 2 * h0;
    return (w0 + w1) / (w0 / d0 + w1 / d1);
  });
}

function spline(s: Float64Array, y: Float64Array, loop: boolean, tangent: Tangent): Spline {
  const n = s.length;
  const m = new Float64Array(n);
  const h = (i: number) => s[i + 1]! - s[i]!;
  const d = (i: number) => (y[i + 1]! - y[i]!) / h(i);
  for (let i = 1; i < n - 1; i++) m[i] = tangent(h(i - 1), h(i), d(i - 1), d(i));
  if (loop) {
    m[0] = m[n - 1] = tangent(h(n - 2), h(0), d(n - 2), d(0));
  } else {
    m[0] = d(0);
    m[n - 1] = d(n - 2);
  }
  return { y, m };
}
