import type { Route } from '../../../route/route';
import { clamp, mix, noise2, randomStream, smoothstep } from '../../noise';

/**
 * Where the mountains stand: long walls that follow the road at a distance and
 * close the valley it lies in, with gaps to look out of. Plain numbers;
 * `crags.ts` makes the rock and `land.ts` the slopes that lead up to it.
 */

/** A point on the middle line of a massif. */
export interface RidgePoint {
  x: number;
  z: number;
  /** Metres from its beginning. */
  along: number;
  /** Across the ridge, towards the road. */
  nx: number;
  nz: number;
  /** From the middle to the foot of the walls. */
  half: number;
  /** Height of the walls about here. */
  tall: number;
}

export interface Massif {
  path: RidgePoint[];
  length: number;
  seed: number;
  /** Size of its smallest parts, 1 for walls that are looked at from nearby. */
  coarse: number;
  gullies: Gully[];
  /** A step in a slope: level with the land behind it, and a wall only in front. */
  step?: true;
}

/** A cleft that runs down a wall. What falls through it lies below in a cone. */
export interface Gully {
  /** Metres from the beginning of the ridge. */
  along: number;
  /** 1 on the side towards the road, -1 on the other. */
  side: number;
  /** Metres into the rock, and from its middle to either edge. */
  deep: number;
  wide: number;
  /** Tip of the cone, and its height over the land there. */
  x: number;
  z: number;
  cone: number;
}

/** No wall is closer to the road than this. */
export const FROM_ROAD = 700;
/** Half the width of the broadest wall, roughly. */
const WIDEST = 200;
/** Between two points of a ridge. */
const STEP = 60;
/** Where the sun of the evening look stands, degrees: no wall there, or the road would lie in its shadow. */
export const EVENING = 262;

export function placeMassifs(route: Route): Massif[] {
  const road: { x: number; z: number }[] = [];
  for (let d = 0; d < route.length; d += ROAD_STEP) {
    const s = route.sample(d);
    road.push({ x: s.east, z: -s.north });
  }
  const seed = Math.round(route.length) + 7;
  return [
    ...ring(road, seed, { near: 1150, far: 1850, gap: [260, 420], long: [1500, 3300], tall: 0.33, coarse: 1 }),
    // Another row behind it, for the gaps.
    ...ring(road, seed + 1, { near: 2700, far: 3400, gap: [500, 1100], long: [1800, 4200], tall: 0.31, coarse: 2.6 }),
  ];
}

/** From the walls down to the cliffs in the slope below them. */
const BANDS_BELOW = 415;
/** No cliff is closer to the road. */
const BANDS_FROM_ROAD = 260;

/** Low cliffs that come and go along the slope below the near walls. */
export function placeBands(route: Route, massifs: readonly Massif[]): Massif[] {
  const road: { x: number; z: number }[] = [];
  for (let d = 0; d < route.length; d += 40) {
    const s = route.sample(d);
    road.push({ x: s.east, z: -s.north });
  }
  const bands: Massif[] = [];
  for (const { path, seed, coarse } of massifs) {
    if (coarse > 1) continue;
    let run: RidgePoint[] = [];
    const finish = () => {
      const length = run.at(-1)?.along ?? 0;
      if (length > 260) {
        for (const p of run) {
          const end = smoothstep(0, 130, Math.min(p.along, length - p.along));
          p.half = mix(28, 62, end);
          p.tall = mix(18, 84 + 34 * noise2(p.along / 160, seed), end);
        }
        bands.push({ path: run, length, seed: seed + bands.length + 1, coarse: 0.45, gullies: [], step: true });
      }
      run = [];
    };
    for (const p of path) {
      const out = p.half + BANDS_BELOW + 70 * noise2(p.along / 260, seed + 3);
      const x = p.x + p.nx * out;
      const z = p.z + p.nz * out;
      const clear = road.every((r) => (r.x - x) ** 2 + (r.z - z) ** 2 > BANDS_FROM_ROAD ** 2);
      if (!clear || noise2(p.along / 300 + 12, seed) < -0.42) {
        finish();
        continue;
      }
      const last = run.at(-1);
      const along = last ? last.along + Math.hypot(x - last.x, z - last.z) : 0;
      if (last && along - last.along < 15) continue;
      run.push({ x, z, along, nx: p.nx, nz: p.nz, half: 0, tall: 0 });
    }
    finish();
  }
  return bands;
}

interface Row {
  /** Distance of the middle line from the road, between these. */
  near: number;
  far: number;
  gap: [number, number];
  long: [number, number];
  /** Height of the walls as a share of their distance. */
  tall: number;
  coarse: number;
}

/** Metres between the points of the road that the mountains look at. */
const ROAD_STEP = 60;
/** Steps round a road from which on mountains stand further apart. */
const LONG = 2600;

/** Walks round the whole road at a changing distance and cuts the way into ridges. */
function ring(road: { x: number; z: number }[], seed: number, row: Row): Massif[] {
  const random = randomStream(seed);
  const between = ([a, b]: [number, number]) => a + (b - a) * random();
  const nearest = { distance: 0, x: 0, z: 0 };
  const look = (x: number, z: number) => {
    let best = Infinity;
    for (const p of road) {
      const d2 = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d2 >= best) continue;
      best = d2;
      nearest.x = p.x;
      nearest.z = p.z;
    }
    nearest.distance = Math.sqrt(best);
  };
  const wanted = (x: number, z: number) =>
    mix(row.near, row.far, smoothstep(-0.42, 0.42, noise2(x / 2100 + seed, z / 2100)));

  const west = road.reduce((a, b) => (b.x < a.x ? b : a));
  let x = west.x - row.near;
  let z = west.z;
  const start = { x, z };
  const line: { x: number; z: number; nx: number; nz: number; distance: number }[] = [];
  let turned = 0;
  let before = NaN;
  // There and back beside the road is twice its length, and a bit for the ends and bends.
  const enough = Math.max(2000, (3 * (road.length * ROAD_STEP)) / STEP);
  for (let i = 0; i < enough; i++) {
    look(x, z);
    const distance = wanted(x, z);
    let nx = (nearest.x - x) / nearest.distance;
    let nz = (nearest.z - z) / nearest.distance;
    // Back to the distance it should have, but never in a sharp bend.
    const off = clamp(nearest.distance - distance, -0.5 * STEP, 0.5 * STEP);
    const last = line.at(-1);
    if (last) {
      // Smooth over the places where the nearest bit of road changes.
      nx = mix(last.nx, nx, 0.22);
      nz = mix(last.nz, nz, 0.22);
      const n = Math.hypot(nx, nz) || 1;
      nx /= n;
      nz /= n;
    }
    line.push({ x, z, nx, nz, distance: nearest.distance });
    const heading = Math.atan2(nz, nx);
    if (!Number.isNaN(before)) turned += Math.atan2(Math.sin(heading - before), Math.cos(heading - before));
    before = heading;
    if (i > 40 && Math.abs(turned) > Math.PI * 1.7 && Math.hypot(x - start.x, z - start.z) < 500) break;
    x += -nz * STEP + nx * off;
    z += nx * STEP + nz * off;
  }

  // The rock of all of them is made before the ride: on a very long one they stand further apart.
  const spare = ((row.long[0] + row.long[1] + row.gap[0] + row.gap[1]) / 2) * Math.max((line.length / LONG) ** 1.5 - 1, 0);

  const massifs: Massif[] = [];
  const evening = (EVENING * Math.PI) / 180;
  const open = (i: number) => {
    const { nx, nz } = line[i]!;
    // Where the wall would stand, seen from the road.
    return -nx * Math.sin(evening) + nz * Math.cos(evening) > 0.88 && row.coarse === 1;
  };
  let from = 2;
  /** Where the way round a winding road comes back to itself, the first ridge stays. */
  const taken = (i: number) =>
    massifs.some(({ path }) => path.some((p) => Math.hypot(p.x - line[i]!.x, p.z - line[i]!.z) < 2.4 * WIDEST + row.gap[0]));
  while (from < line.length) {
    let to = Math.min(from + Math.round(between(row.long) / STEP), line.length - 4);
    while (from < to && (open(from) || taken(from))) from++;
    for (let i = from; i < to; i++) if (open(i) || taken(i)) to = i;
    if (to - from > 9) massifs.push(ridge(line.slice(from, to + 1), Math.floor(random() * 1e6), row));
    from = to + Math.max(Math.round((between(row.gap) + spare) / STEP), 3);
    if (from >= line.length - 6) break;
  }
  return massifs;
}

function ridge(line: { x: number; z: number; nx: number; nz: number; distance: number }[], seed: number, row: Row): Massif {
  const path: RidgePoint[] = [];
  let along = 0;
  line.forEach((p, i) => {
    const last = line[i - 1];
    if (last) along += Math.hypot(p.x - last.x, p.z - last.z);
    path.push({ ...p, along, half: 0, tall: 0 });
  });
  const summit = 0.3 + 0.4 * ((seed % 97) / 97);
  path.forEach((p, i) => {
    const { distance } = line[i]!;
    const share = p.along / along;
    const fall = Math.abs(share - summit) / Math.max(summit, 1 - summit);
    // Ends run out in lower steps, and saddles lie between the summits.
    const end = smoothstep(0, 420, Math.min(p.along, along - p.along));
    const waves = noise2(p.along / 470 + seed, 3.7);
    p.half = mix(70, 175 + 45 * waves, end) * (row.coarse > 1 ? 1.5 : 1);
    p.half = Math.min(p.half, distance - FROM_ROAD);
    p.tall = distance * row.tall * (1.12 - 0.3 * fall ** 1.6 + 0.5 * waves) * mix(0.45, 1, end);
  });
  return { path, length: along, seed, coarse: row.coarse, gullies: gulliesOf(path, along, seed, Math.sqrt(row.coarse)) };
}

function gulliesOf(path: readonly RidgePoint[], length: number, seed: number, size: number): Gully[] {
  const random = randomStream(seed + 5);
  const gullies: Gully[] = [];
  for (const side of [1, -1]) {
    for (let along = 120 + 160 * random(); along < length - 100; along += (130 + 300 * random() ** 1.4) * size) {
      const i = Math.min(path.findIndex((p) => p.along > along), path.length - 1);
      const [a, b] = [path[i - 1]!, path[i]!];
      const t = (along - a.along) / (b.along - a.along);
      const deep = (24 + 46 * random()) * size;
      const out = mix(a.half, b.half, t) - 0.55 * deep;
      gullies.push({
        along, side, deep,
        wide: (22 + 34 * random()) * size,
        x: mix(a.x, b.x, t) + side * out * mix(a.nx, b.nx, t),
        z: mix(a.z, b.z, t) + side * out * mix(a.nz, b.nz, t),
        cone: Math.min((40 + 125 * random() ** 1.2) * size, 0.27 * mix(a.tall, b.tall, t)),
      });
    }
  }
  return gullies;
}

const CELL = 120;
interface Stretch {
  a: RidgePoint;
  b: RidgePoint;
}

/** Finds the nearest massif quickly. */
export class Surroundings {
  private readonly cells = new Map<number, Stretch[]>();

  constructor(
    private readonly massifs: readonly Massif[],
    /** Further from the walls than this, nothing is found. */
    private readonly reach: number,
  ) {}

  /** Metres inside the walls of the nearest massif, negative outside; -Infinity if none is near. */
  inside(x: number, z: number): number {
    const i = Math.floor(x / CELL);
    const j = Math.floor(z / CELL);
    const key = i * 65536 + j;
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, (cell = this.collect((i + 0.5) * CELL, (j + 0.5) * CELL)));
    let most = -Infinity;
    for (const { a, b } of cell) {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
      const ox = a.x + dx * t - x;
      const oz = a.z + dz * t - z;
      const inside = a.half + (b.half - a.half) * t - Math.sqrt(ox * ox + oz * oz);
      if (inside > most) most = inside;
    }
    return most < -this.reach ? -Infinity : most;
  }

  /** The stretches that can be nearest to some place in a cell. */
  private collect(x: number, z: number): Stretch[] {
    const all: { a: RidgePoint; b: RidgePoint; inside: number }[] = [];
    let most = -Infinity;
    for (const { path } of this.massifs) {
      for (let i = 0; i + 1 < path.length; i++) {
        const a = path[i]!;
        const b = path[i + 1]!;
        const inside = Math.max(a.half, b.half) - Math.hypot((a.x + b.x) / 2 - x, (a.z + b.z) / 2 - z);
        if (inside < -this.reach - 2 * CELL) continue;
        most = Math.max(most, inside);
        all.push({ a, b, inside });
      }
    }
    // Twice from the middle to a corner, half a stretch at either end, and what its width changes.
    const slack = 1.42 * CELL + STEP * 1.5 + 30;
    return all.filter((s) => s.inside > most - slack);
  }
}

/** So far from the walls there may be scree. */
export const SCREE = 380;
/** Rise over run of a cone of loose stones, on top of the slope it lies on. */
const REPOSE = 0.44;

/**
 * Loose stones below the walls: a cone under each gully, as high as its tip
 * says, grown together at their feet with what crumbles off everywhere else.
 */
export class Scree {
  private readonly cells = new Map<number, Gully[]>();

  constructor(massifs: readonly Massif[]) {
    for (const g of massifs.flatMap((m) => m.gullies)) {
      const reach = (g.cone / REPOSE) * 1.2;
      for (let i = Math.floor((g.x - reach) / CELL); i <= Math.floor((g.x + reach) / CELL); i++) {
        for (let j = Math.floor((g.z - reach) / CELL); j <= Math.floor((g.z + reach) / CELL); j++) {
          const cell = this.cells.get(i * 65536 + j);
          if (cell) cell.push(g);
          else this.cells.set(i * 65536 + j, [g]);
        }
      }
    }
  }

  /** Metres of it on the slope, at a place so far inside the walls of the nearest massif. */
  height(x: number, z: number, inside: number): number {
    if (inside < -SCREE) return 0;
    const near = clamp(1 + inside / 210, 0, 1);
    let high = 30 * near * near * (1 + 0.3 * noise2(x / 80, z / 80 + 4));
    for (const g of this.cells.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) ?? []) {
      const dx = x - g.x;
      const dz = z - g.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      // Tongues: some stones rolled further than others.
      const ragged = 1 + 0.14 * noise2((dx / (distance + 20)) * 5 + g.along, (dz / (distance + 20)) * 5)
        + 0.05 * noise2((dx / (distance + 8)) * 19, (dz / (distance + 8)) * 19 + g.along);
      const cone = g.cone - (distance * REPOSE) / ragged;
      if (cone <= -14) continue;
      // Straight slopes, with runnels down them, that run out at the foot, and valleys where two meet.
      const lies = cone > 14 ? cone : (cone + 14) ** 2 / 56;
      const between = Math.max(10 - Math.abs(high - lies), 0);
      high = Math.max(high, lies) + (between * between) / 40;
    }
    return high;
  }
}
