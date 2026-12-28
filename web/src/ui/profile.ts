const MAX_SAMPLES = 300;
/** The least height a profile spans, so a flat route looks flat. */
const MIN_RELIEF_M = 40;
/** Gradients are averaged over this far: a single steep metre isn't a climb. */
const STEEPEST_OVER_M = 100;
/** Of the height, below the lowest point. */
const FOOT = 0.16;

/** A road from the side: a loaded route, or `alongEvenly`. */
export interface Course {
  total_distance_m: number;
  points: { distance_m: number; elevation_m: number }[];
}

/** A course of nothing but elevations at even distances, as a list of routes has them. */
export function alongEvenly(elevations: number[], total_distance_m: number): Course {
  const step = total_distance_m / (elevations.length - 1);
  return {
    total_distance_m,
    points: elevations.map((elevation_m, i) => ({ distance_m: i * step, elevation_m })),
  };
}

export interface Profile {
  /** SVG path of the land in a 1000 x 100 box, closed along the bottom. */
  area: string;
  climbM: number;
  steepestPct: number;
  lowestM: number;
  highestM: number;
  /** Where the road is at a distance, as fractions from the left and from the bottom. */
  at(distanceM: number): { x: number; y: number };
}

export function createProfile({ points, total_distance_m }: Course): Profile {
  let climbM = 0;
  let lowestM = Infinity;
  let highestM = -Infinity;
  let steepestPct = 0;
  let back = 0;
  points.forEach((p, i) => {
    lowestM = Math.min(lowestM, p.elevation_m);
    highestM = Math.max(highestM, p.elevation_m);
    if (i > 0) climbM += Math.max(0, p.elevation_m - points[i - 1]!.elevation_m);
    while (p.distance_m - points[back + 1]!.distance_m >= STEEPEST_OVER_M) back++;
    const run = p.distance_m - points[back]!.distance_m;
    if (run >= STEEPEST_OVER_M) {
      const rise = p.elevation_m - points[back]!.elevation_m;
      steepestPct = Math.max(steepestPct, (rise / run) * 100);
    }
  });

  const relief = Math.max(highestM - lowestM, MIN_RELIEF_M);
  const height = (elevation: number) => FOOT + ((elevation - lowestM) / relief) * (1 - FOOT);
  const at = (distanceM: number) => {
    const d = Math.min(Math.max(distanceM, 0), total_distance_m);
    let lo = 0;
    let hi = points.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid]!.distance_m <= d) lo = mid;
      else hi = mid;
    }
    const a = points[lo]!;
    const b = points[hi]!;
    const t = Math.min((d - a.distance_m) / (b.distance_m - a.distance_m), 1);
    return {
      x: d / total_distance_m,
      y: height(a.elevation_m + (b.elevation_m - a.elevation_m) * t),
    };
  };

  const count = Math.min(points.length, MAX_SAMPLES);
  const line = Array.from({ length: count }, (_, i) => {
    const { x, y } = at((i / (count - 1)) * total_distance_m);
    return `${(x * 1000).toFixed(1)} ${((1 - y) * 100).toFixed(1)}`;
  });
  return {
    area: `M0 100L${line.join('L')}L1000 100Z`,
    climbM,
    steepestPct,
    lowestM,
    highestM,
    at,
  };
}
