import { angleDelta, emptySample, type Route } from './route';

/** A stretch of a route that runs along a road the route has been on before. */
export interface Retrace {
  from: number;
  to: number;
  /** Whether it runs the other way than the first time. */
  turned: boolean;
  /** Distances along the route, and where the route was at the same place the first time. */
  at: Float64Array;
  first: Float64Array;
  /** Metres at either end in which the route comes over from its own line to the old one, 0 for none. */
  fadeIn: number;
  fadeOut: number;
}

/** Distance between the places compared, metres. */
const STEP = 5;
/** Closer than this along the route it is one and the same bit of road. */
const SEPARATE = 60;
/** Two passes are on one road if they come this close and stay within the other distance. */
const MEET = 8;
const STAY = 14;
/** Even a GPS gets the height right to within this. The legs of a hairpin soon differ by more. */
const LEVEL = 6;
/**
 * But a barometer goes with the weather. Over a stretch this long, heights that
 * are up to `DRIFTED` apart and hardly change it, by no more than `DRIFTS`
 * within `DRIFT_OVER`, are those of one road.
 */
const DRIFTED = 25;
const DRIFT_LENGTH = 300;
const DRIFT_OVER = 200;
const DRIFTS = 6;
/** Shorter ones are crossings and junctions. */
const SHORTEST = 100;
/** Passes that differ by more than about 25 degrees go different ways. */
const PARALLEL = 0.9;
/** Metres in which two passes may seem to part and still be on one road. */
const GAP = 30;
const FADE = 50;
/** Metres of fading for each metre of height between the two lines. */
const FADE_PER_RISE = 40;

/**
 * Has a route use one road where it comes the same way again: back from an
 * out-and-back, or on another lap. A survey never gives the same line twice,
 * and built separately, two roads would lie half on top of each other. For
 * the scenery; numbers about the ride come from the route as it is.
 */
export function asOneRoad(route: Route): Route {
  route.roundCorners();
  route.retraces = findRetraces(route);
  route.meetItself();
  return route;
}

interface Place {
  x: number;
  y: number;
  z: number;
  east: number;
  north: number;
}

export function findRetraces(route: Route): Retrace[] {
  const sample = emptySample();
  const placeAt = (distance: number): Place => {
    const { east, north, elevation, heading } = route.sample(distance, sample);
    return { x: east, y: north, z: elevation, east: Math.sin(heading), north: Math.cos(heading) };
  };
  const steps = Math.max(1, Math.round(route.length / STEP));
  const step = route.length / steps;
  const places = Array.from({ length: steps + 1 }, (_, i) => placeAt(i * step));

  // Only roads the route was on for the first time, so that a third lap follows the first.
  const known = new Set<number>();
  const cells = new Map<string, number[]>();
  const learn = (i: number) => {
    known.add(i);
    const { x, y } = places[i]!;
    const key = `${Math.floor(x / STAY)},${Math.floor(y / STAY)}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  };

  /** How far the road beside place `i` is, and where along the route, if it runs the same way or straight against. */
  const compare = (i: number, j: number, level: number) => {
    const here = places[i]!;
    const there = places[j]!;
    const along = here.east * there.east + here.north * there.north;
    if (Math.abs(along) < PARALLEL || Math.abs(here.z - there.z) > level) return null;
    const dx = here.x - there.x;
    const dy = here.y - there.y;
    const ahead = Math.min(Math.max(dx * there.east + dy * there.north, -step), step);
    const first = Math.min(Math.max(j * step + ahead, 0), route.length);
    return { first, turned: along < 0, away: Math.hypot(dx - there.east * ahead, dy - there.north * ahead), rise: here.z - there.z };
  };
  type Match = NonNullable<ReturnType<typeof compare>>;

  const meet = (i: number, level: number): Match | null => {
    let best: Match | null = null;
    const { x, y } = places[i]!;
    const cx = Math.floor(x / STAY);
    const cy = Math.floor(y / STAY);
    for (let a = cx - 1; a <= cx + 1; a++) {
      for (let b = cy - 1; b <= cy + 1; b++) {
        for (const j of cells.get(`${a},${b}`) ?? []) {
          if ((i - j) * step < SEPARATE) continue;
          const match = compare(i, j, level);
          if (match && match.away < (best?.away ?? MEET)) best = match;
        }
      }
    }
    return best;
  };
  const stay = (i: number, { first, turned }: Match, level: number): Match | null => {
    const expected = Math.round(first / step) + (turned ? -1 : 1);
    let best: Match | null = null;
    for (let j = expected - 3; j <= expected + 3; j++) {
      if (!known.has(j) || (i - j) * step < SEPARATE) continue;
      const match = compare(i, j, level);
      if (!match || match.turned !== turned || match.away >= (best?.away ?? STAY)) continue;
      best = match;
    }
    if (best) best.first = turned ? Math.min(best.first, first) : Math.max(best.first, first);
    return best;
  };

  /** As far as there is a road beside the route from place `start` on. */
  const follow = (start: number, level: number): Match[] => {
    const run: Match[] = [];
    let match = meet(start, level);
    let last = 0;
    for (let i = start; match; ) {
      run.push(match);
      if (++i > steps) break;
      const next: Match | null = stay(i, match, level);
      if (next) last = run.length;
      // A few bad points don't end it: go on as if they were in line.
      else if ((run.length - last) * step >= GAP) break;
      match = next ?? { ...match, first: Math.min(Math.max(match.first + (match.turned ? -step : step), 0), route.length) };
    }
    run.length = Math.min(run.length, last + 1);
    return run;
  };
  /** Whether the heights of two passes are apart because of the weather, and not because of a hill. */
  const drifted = (run: Match[]): boolean => {
    if ((run.length - 1) * step < DRIFT_LENGTH) return false;
    const over = Math.round(DRIFT_OVER / step);
    return run.every(({ rise }, k) => k < over || Math.abs(rise - run[k - over]!.rise) < DRIFTS);
  };

  const found: Retrace[] = [];
  let i = 0;
  while (i <= steps) {
    let run = follow(i, DRIFTED);
    if (run.some(({ rise }) => Math.abs(rise) > LEVEL) && !drifted(run)) run = follow(i, LEVEL);
    if (run.length === 0) {
      learn(i++);
      continue;
    }
    if ((run.length - 1) * step >= SHORTEST) found.push(retrace(i, run));
    else {
      // Not the first place only: that would search the same few again and again.
      for (let k = i; k < i + run.length; k++) learn(k);
    }
    i += run.length;
  }
  return joined(found, step);

  function retrace(start: number, run: Match[]): Retrace {
    const { turned } = run[0]!;
    let at = run.map((_, k) => (start + k) * step);
    // Nearest places jump about a little, and the rider's speed would with them.
    let first = run.map((_, k) => {
      const reach = Math.min(3, k, run.length - 1 - k);
      let sum = 0;
      for (let n = k - reach; n <= k + reach; n++) sum += run[n]!.first;
      return sum / (2 * reach + 1);
    });
    const lastFirst = first.at(-1)!;
    const atEnd = start + run.length - 1 === steps;
    // On the way home, a loop's end is its start.
    const home = atEnd && route.isLoop && turned && lastFirst < MEET;
    if (home) first[first.length - 1] = 0;

    // Straight after turning round, the two are too close along the route to be told apart.
    const turn = (at[0]! + first[0]!) / 2;
    let folded = turned && at[0]! - first[0]! < SEPARATE + 4 * STEP;
    for (let k = Math.ceil(turn / step); folded && k < start; k++) {
      const { x, y } = places[k]!;
      const back = placeAt(2 * turn - k * step);
      folded = Math.hypot(x - back.x, y - back.y) < MEET;
    }
    if (folded) {
      at = [turn, ...at];
      first = [turn, ...first];
    }

    const rise = (k: number) => Math.abs(places[start + k]!.z - placeAt(first[folded ? k + 1 : k]!).z);
    const length = at.at(-1)! - at[0]!;
    const fade = (k: number) => Math.min(Math.max(FADE, FADE_PER_RISE * rise(k)), length / 2);
    return {
      from: at[0]!,
      to: at.at(-1)!,
      turned,
      at: Float64Array.from(at),
      first: Float64Array.from(first),
      fadeIn: folded ? 0 : fade(0),
      fadeOut: home || (atEnd && !route.isLoop) ? 0 : fade(run.length - 1),
    };
  }
}

/**
 * Where one stretch ends and the next begins, the route would leave the old road
 * and come back to it at once: at the start of every lap, and at both ends of a
 * hill that is ridden again and again. It stays on the roads that are there.
 */
function joined(found: readonly Retrace[], step: number): Retrace[] {
  const result: Retrace[] = [];
  for (let next of found) {
    const last = result.at(-1);
    if (last && next.from - last.to < 2.5 * step) {
      const [end, start] = [last.first.at(-1)!, next.first[0]!];
      // Following the first time, it may have turned round with it already.
      const fold = found.find((r) => r.turned && r.first[0] === r.from && end > r.from && end < r.from + 2 * SEPARATE);
      const past = fold ? fold.first.findIndex((first) => first <= start) : -1;
      if (fold && past > 0 && last.turned !== next.turned && Math.abs(firstPass(fold, end) - start) <= 3 * step) {
        const t = (fold.first[past - 1]! - start) / (fold.first[past - 1]! - fold.first[past]!);
        const there = fold.at[past - 1]! + (fold.at[past]! - fold.at[past - 1]!) * t;
        result[result.length - 1] = { ...longer(last, next.from, there), fadeOut: 0 };
        next = { ...next, fadeIn: 0 };
      } else if (last.turned !== next.turned && Math.abs(end - start) <= 3 * step) {
        // Turning round on the old road.
        const seam = (last.to + next.from) / 2;
        const there = (end + start) / 2;
        result[result.length - 1] = { ...longer(last, seam, there), fadeOut: 0 };
        next = { ...next, from: seam, at: Float64Array.of(seam, ...next.at), first: Float64Array.of(there, ...next.first), fadeIn: 0 };
      } else if (!last.turned && !next.turned) {
        // An earlier lap went from the same place to the same line: take its way.
        const over = found.find((r) => r.to < last.to && !r.turned && r.fadeIn > 0 && Math.abs(r.from - end) <= 2 * step && Math.abs(r.first[0]! - start) <= 3 * step);
        const onWay = (first: number) => over!.from + first - over!.first[0]!;
        const count = over ? next.first.findIndex((first) => onWay(first) >= over.from + over.fadeIn) : -1;
        if (over && count > 0 && onWay(start) > end) {
          const to = next.at[count]!;
          const way = Float64Array.from(next.first.subarray(0, count + 1), onWay);
          result[result.length - 1] = { ...longer(last, next.from, way[0]!), fadeOut: 0 };
          result.push({ from: next.from, to, turned: false, at: next.at.slice(0, count + 1), first: way, fadeIn: 0, fadeOut: 0 });
          next = { ...next, from: to, at: next.at.slice(count), first: next.first.slice(count), fadeIn: 0 };
        }
      }
    }
    result.push(next);
  }
  return result;
}

const longer = (stretch: Retrace, to: number, first: number): Retrace => ({
  ...stretch, to, at: Float64Array.of(...stretch.at, to), first: Float64Array.of(...stretch.first, first),
});

/** Where the route was the first time it came to a place on this stretch. */
export function firstPass({ at, first }: Retrace, distance: number): number {
  let lo = 0;
  let hi = at.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (at[mid]! <= distance) lo = mid;
    else hi = mid - 1;
  }
  const t = Math.min(Math.max((distance - at[lo]!) / (at[lo + 1]! - at[lo]!), 0), 1);
  return first[lo]! + (first[lo + 1]! - first[lo]!) * t;
}

/** How far the route has come over to the old line, 0 to 1. */
export function onOldLine({ from, to, fadeIn, fadeOut }: Retrace, distance: number): number {
  const ease = (t: number) => t * t * (3 - 2 * t);
  const a = fadeIn === 0 ? 1 : ease(Math.min((distance - from) / fadeIn, 1));
  const b = fadeOut === 0 ? 1 : ease(Math.min((to - distance) / fadeOut, 1));
  return a * b;
}

export const towards = (a: number, b: number, t: number) => a + angleDelta(a, b) * t;
