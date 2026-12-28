import type { Route } from './route';

/** A place where a route crosses a road it has been on before, at about the same height. */
export interface Crossing {
  /** Distances along the route: now, and the first time. */
  at: number;
  first: number;
  /** Of the road that was there first: where, how high, which way (radians from north), how steep. */
  east: number;
  north: number;
  elevation: number;
  heading: number;
  gradient: number;
  /** Metres before and after `at` in which the later road gives way to the first... */
  before: number;
  after: number;
  /** ...and in how many of them only as its distance from the first road says. */
  reach: number;
}

/** Where two stretches of road cross on the map. */
export interface Meeting {
  first: number;
  at: number;
  /** Sine of the angle between them. */
  sine: number;
}

/** Closer along the route, it is the same bit of road. */
const SEPARATE = 40;
/** Metres between the places looked at. */
const STEP = 5;
/** Flatter than some 25 degrees, two passes run beside each other: see `retrace.ts`. */
const FLATTEST = 0.42;
/**
 * A road that passes another by more than this has a bridge there. Less isn't
 * enough to ride under, so it is one junction, surveyed twice.
 */
export const BRIDGE_FROM = 4.5;
/** Within this distance of its middle, the first road has its way; the later is on its own again after the second. */
const JUNCTION = 5.5;
const AWAY = 22;
/** Two crossings closer than this along the route are one. */
const SAME = 2 * JUNCTION;
/** Metres along the road in which half the difference is made up, and more for each metre of it. */
const FADE = 50;
const FADE_PER_RISE = 40;

const ease = (t: number) => t * t * (3 - 2 * t);

export function findMeetings(route: Route): Meeting[] {
  const steps = Math.max(1, Math.round(route.length / STEP));
  const step = route.length / steps;
  const east = new Float64Array(steps + 1);
  const north = new Float64Array(steps + 1);
  for (let i = 0; i <= steps; i++) ({ east: east[i], north: north[i] } = route.sample(i === steps ? route.length - 1e-6 : i * step));

  const cells = new Map<string, number[]>();
  const size = STEP * 4;
  const found: Meeting[] = [];
  for (let i = 0; i < steps; i++) {
    if (route.before((i + 0.5) * step)) continue;
    const [ax, ay, bx, by] = [east[i]!, north[i]!, east[i + 1]!, north[i + 1]!];
    const [dx, dy] = [bx - ax, by - ay];
    const mine: string[] = [];
    for (let x = Math.floor(Math.min(ax, bx) / size); x <= Math.floor(Math.max(ax, bx) / size); x++) {
      for (let y = Math.floor(Math.min(ay, by) / size); y <= Math.floor(Math.max(ay, by) / size); y++) mine.push(`${x},${y}`);
    }
    const others = new Set(mine.flatMap((key) => cells.get(key) ?? []));
    for (const j of others) {
      const along = (i - j) * step;
      if (along < SEPARATE || (route.isLoop && route.length - along < SEPARATE)) continue;
      const [cx, cy] = [east[j]!, north[j]!];
      const [ex, ey] = [east[j + 1]! - cx, north[j + 1]! - cy];
      const cross = dx * ey - dy * ex;
      const sine = Math.abs(cross) / (Math.hypot(dx, dy) * Math.hypot(ex, ey) || 1);
      if (sine < FLATTEST) continue;
      const t = ((cx - ax) * ey - (cy - ay) * ex) / cross;
      const u = ((cx - ax) * dy - (cy - ay) * dx) / cross;
      if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
      found.push({ first: (j + u) * step, at: (i + t) * step, sine });
    }
    for (const key of mine) {
      const cell = cells.get(key);
      if (cell) cell.push(i);
      else cells.set(key, [i]);
    }
  }
  return found;
}

/**
 * How much to raise each of the places `s` along the route, so that roads meet
 * where they cross. Each gives way by half, over a distance that makes it a
 * slight slope.
 */
export function levelled(route: Route, s: Float64Array, meetings: readonly Meeting[]): Float64Array {
  const raise = new Float64Array(s.length);
  const ends = meetings.flatMap(({ first, at }) => {
    const rise = route.sample(at).elevation - route.sample(first).elevation;
    if (Math.abs(rise) >= BRIDGE_FROM) return [];
    const apart = route.isLoop ? Math.min(at - first, route.length - at + first) : at - first;
    // Not as far as the other end, which has to move the other way.
    const reach = Math.min(FADE + FADE_PER_RISE * Math.abs(rise), apart / 2);
    return [{ rise, first, at, reach }];
  });
  const at = (d: number) => {
    const i = Math.min(Math.max(upper(s, d) - 1, 0), s.length - 2);
    return raise[i]! + ((raise[i + 1]! - raise[i]!) * (d - s[i]!)) / (s[i + 1]! - s[i]!);
  };
  const lift = (d: number, by: number, reach: number) => {
    for (const lap of route.isLoop ? [-route.length, 0, route.length] : [0]) {
      for (let i = upper(s, d + lap - reach); i < s.length && s[i]! < d + lap + reach; i++) {
        raise[i]! += by * ease(1 - Math.abs(s[i]! - d - lap) / reach);
      }
    }
  };
  // What is done at one crossing moves its neighbours a little: go round until all fit.
  for (let round = 0; round < 40; round++) {
    let worst = 0;
    for (const { rise, first, at: later, reach } of ends) {
      const off = rise + at(later) - at(first);
      worst = Math.max(worst, Math.abs(off));
      lift(later, -off / 2, reach);
      lift(first, off / 2, reach);
    }
    if (worst < 0.01) break;
  }
  return raise;
}

/**
 * The meetings that are junctions, once the roads are at one height there, in
 * order. Each ends where the next one begins, or the road would have a step there.
 */
export function junctions(route: Route, meetings: readonly Meeting[]): (Meeting & Pick<Crossing, 'before' | 'after' | 'reach'>)[] {
  const level = meetings
    .filter(({ first, at }) => Math.abs(route.sample(at).elevation - route.sample(first).elevation) <= 1)
    .toSorted((a, b) => a.at - b.at || a.first - b.first)
    .filter(({ at }, i, all) => i === 0 || at - all[i - 1]!.at >= SAME);
  const gap = (i: number) => {
    if (i >= 0 && i + 1 < level.length) return level[i + 1]!.at - level[i]!.at;
    return route.isLoop ? level[0]!.at + route.length - level.at(-1)!.at : Infinity;
  };
  return level.map((meeting, i) => {
    const reach = AWAY / meeting.sine;
    return { ...meeting, reach, before: Math.min(1.5 * reach, gap(i - 1) / 2), after: Math.min(1.5 * reach, gap(i) / 2) };
  });
}

/** A place near a crossing as seen from the road that was there first: metres along it and to its right. */
export function onFirst({ east, north, heading }: Crossing, x: number, y: number): { along: number; across: number } {
  const [sin, cos] = [Math.sin(heading), Math.cos(heading)];
  const [dx, dy] = [x - east, y - north];
  return { along: dx * sin + dy * cos, across: dx * cos - dy * sin };
}

/**
 * How much the later road follows the surface of the first, `past` metres after
 * the crossing (negative before it) and `across` metres from the middle of the
 * first road; and how fast that changes with either.
 */
export function givesWay(crossing: Crossing, across: number, past: number): { share: number; slope: number; fade: number } {
  const near = falls(Math.abs(across), JUNCTION, AWAY);
  // A road that bends stays near the first one for longer: by the end it is on its own all the same.
  const end = past < 0 ? crossing.before : crossing.after;
  const on = falls(Math.abs(past), Math.min(crossing.reach, Math.max(end / 3, end - crossing.reach / 2)), end);
  return { share: near.share * on.share, slope: near.slope * Math.sign(across) * on.share, fade: on.slope * Math.sign(past) * near.share };
}

/** From 1 to 0 between two distances. */
function falls(distance: number, from: number, to: number): { share: number; slope: number } {
  const t = (distance - from) / (to - from);
  if (t <= 0) return { share: 1, slope: 0 };
  if (t >= 1) return { share: 0, slope: 0 };
  return { share: 1 - ease(t), slope: (-6 * t * (1 - t)) / (to - from) };
}

/** Index of the first of the sorted values that is larger. */
function upper(values: Float64Array, value: number): number {
  let [lo, hi] = [0, values.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
