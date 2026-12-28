import type { Route } from '../../../route/route';
import { clamp, fbm, hash2, mix, noise2, smoothstep } from '../../noise';
import { Surroundings, type Dome } from '../outback/formations';

/**
 * Where the sea lies around a route, and where bays, headlands and islands are.
 *
 * A route is only a line with heights, so the shore is made to fit it: it runs
 * along the road, near where the road is low and further off where it is high,
 * which keeps the slope between them one that a hillside can have. The sea level
 * is a little below the lowest point of the road, so no road is ever under water.
 *
 * Which side the sea is on follows from the shape of the route. Water that comes
 * in from afar stops at the road: a loop becomes an island or a cape with the
 * land inside it. A route from one place to another is part of a coast that goes
 * on beyond both of its ends, with the land on the side that rises.
 */

/** Metres from the sea level up to the lowest road. */
export const FREEBOARD = 3.4;
/** From the road to the water: always this much, and so much more for every metre of height. */
const NEAREST = 48;
const PER_METRE = 1.95;
/** How deep the open sea is. Nobody can see the bottom of it. */
export const DEEPEST = 34;

/** Spacing of the grid the general course of the shore is read from. */
const CELL = 64;
const COARSE_SAMPLES = 500;
/** The coast on either side of an open route goes on for so long. */
const ONWARD = 14_000;

/** Places whose answers are kept: more than a tile of the land has. A power of two. */
const KEPT = 4096;
/** Spreads the points of a grid, whatever its spacing, over the places in a table. */
const slotOf = (x: number, z: number) =>
  (Math.imul(Math.imul((x * 8) | 0, 0x9e3779b1) ^ Math.imul((z * 8) | 0, 0x85ebca6b), 0x27d4eb2f) >>> 16) & (KEPT - 1);

/**
 * A function of the place that knows its latest answers: the ground asks for
 * several things at each point, first all heights of a tile and then what covers it.
 */
export function remembered(of: (x: number, z: number) => number): (x: number, z: number) => number {
  const [xs, zs, answers] = [new Float64Array(KEPT).fill(NaN), new Float64Array(KEPT), new Float64Array(KEPT)];
  return (x, z) => {
    const slot = slotOf(x, z);
    if (xs[slot] === x && zs[slot] === z) return answers[slot]!;
    const answer = of(x, z);
    xs[slot] = x;
    zs[slot] = z;
    answers[slot] = answer;
    return answer;
  };
}

export interface Shore {
  /** Height of the water above the level that all heights count from. */
  level: number;
  /** Metres from the water's edge, about: positive on land, negative at sea. */
  inland(x: number, z: number): number;
  /** Whether the shore there is rock, 1, or a beach, 0. */
  rocky(x: number, z: number): number;
  /** Metres from the road to the shore it runs along. */
  strip(x: number, z: number): number;
  /** Metres from the road, negative on the sea's side. */
  landward(x: number, z: number): number;
  /** Low islands, out at sea. */
  islands: readonly Dome[];
  /** Bare rocks a stone's throw off the beaches. They are bodies of their own, not part of the ground. */
  islets: readonly Dome[];
  /** Metres inside the nearest islet, negative outside. */
  islet(x: number, z: number): number;
  /** Metres inside the nearest island, negative outside. */
  island(x: number, z: number): number;
}

interface Point {
  x: number;
  z: number;
  /** Above the sea. */
  y: number;
}

export function createShore(route: Route, lowest: number): Shore {
  const level = lowest - FREEBOARD;
  const road: Point[] = [];
  const count = Math.max(16, Math.min(COARSE_SAMPLES, Math.ceil(route.length / 25)));
  for (let i = 0; i <= count; i++) {
    const s = route.sample(i === count && route.isLoop ? 0 : (i / count) * route.length);
    road.push({ x: s.east, z: -s.north, y: s.elevation - level });
  }
  const line = isRound(road) ? road : withCoastBeyond(road);
  const side = new Sides(line, road);

  const nodes = new Map<number, { landward: number; height: number }>();
  function nodeAt(i: number, j: number) {
    const key = i * 65536 + j;
    let node = nodes.get(key);
    if (node) return node;
    const [x, z] = [i * CELL, j * CELL];
    let nearest = Infinity;
    let weights = 0;
    let sum = 0;
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k]!;
      const b = line[k + 1]!;
      const [dx, dz] = [b.x - a.x, b.z - a.z];
      const along = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const d2 = (x - a.x - dx * along) ** 2 + (z - a.z - dz * along) ** 2;
      if (d2 < nearest) nearest = d2;
      const w = 1 / ((d2 + 6400) * Math.sqrt(d2 + 6400));
      weights += w;
      sum += w * mix(a.y, b.y, along);
    }
    node = { landward: Math.sqrt(nearest) * side.at(x, z), height: sum / weights };
    nodes.set(key, node);
    return node;
  }

  const lay = { landward: 0, height: 0 };
  const kept = { x: new Float64Array(KEPT).fill(NaN), z: new Float64Array(KEPT), landward: new Float64Array(KEPT), height: new Float64Array(KEPT) };
  const [wx, wz] = [new Float64Array(4), new Float64Array(4)];
  /** Fills in `lay`: smooth, so that the grid never shows. */
  function layAt(x: number, z: number): void {
    const slot = slotOf(x, z);
    if (kept.x[slot] === x && kept.z[slot] === z) {
      lay.landward = kept.landward[slot]!;
      lay.height = kept.height[slot]!;
      return;
    }
    const i = Math.floor(x / CELL);
    const j = Math.floor(z / CELL);
    bspline(x / CELL - i, wx);
    bspline(z / CELL - j, wz);
    lay.landward = lay.height = 0;
    for (let b = 0; b < 4; b++) {
      for (let a = 0; a < 4; a++) {
        const node = nodeAt(i + a - 1, j + b - 1);
        const w = wx[a]! * wz[b]!;
        lay.landward += w * node.landward;
        lay.height += w * node.height;
      }
    }
    kept.x[slot] = x;
    kept.z[slot] = z;
    kept.landward[slot] = lay.landward;
    kept.height[slot] = lay.height;
  }

  /** Where the land reaches out, positive, and where the sea reaches in. */
  const reach = remembered((x, z) => 1.15 * noise2(x / 540 + 17.3, z / 540 - 4.1) + 0.4 * noise2(x / 210 - 3, z / 210 + 8));

  const strip = remembered((x, z) => {
    layAt(x, z);
    const plain = NEAREST + PER_METRE * lay.height;
    const out = reach(x, z);
    // Heads of rock stick out further than bays cut in.
    return plain * (1 + 0.32 * clamp(out, -0.8, 1)) + 260 * smoothstep(0.2, 0.95, out) * smoothstep(6, 24, lay.height);
  });

  const mainRocky = remembered((x, z) => {
    layAt(x, z);
    return smoothstep(0.02, 0.34, (lay.height - 17) / 60 + 0.62 * reach(x, z) + 0.1 * noise2(x / 90, z / 90));
  });

  const mainland = remembered((x, z) => {
    const wide = strip(x, z);
    layAt(x, z);
    const c = lay.landward + wide;
    if (Math.abs(c) > 260) return c;
    const rocky = mainRocky(x, z);
    // Rock breaks off in lumps; sand lies in long curves.
    const ragged = 9 * fbm(x / 34, z / 34, 3) * rocky + 4 * noise2(x / 120, z / 120) * (1 - rocky);
    return c + ragged * smoothstep(260, 60, Math.abs(c));
  });

  const islands = placeIslands(road, (x, z) => {
    const wide = strip(x, z);
    layAt(x, z);
    return lay.landward + wide;
  });
  const near = new Surroundings(islands, 900);
  const island = remembered((x, z) => {
    const inside = near.inside(x, z);
    return inside < -700 ? inside : inside + 10 * fbm(x / 45, z / 45, 2) * smoothstep(-700, -300, inside);
  });

  const inland = remembered((x, z) => Math.max(mainland(x, z), island(x, z)));
  const islets = placeIslets(road, inland, mainRocky);
  const around = new Surroundings(islets, 160);
  const islet = remembered((x, z) => around.inside(x, z));
  const rocky = remembered((x, z) => {
    const main = mainRocky(x, z);
    const own = island(x, z);
    if (own < -900) return main;
    return mix(main, 0.92, smoothstep(-160, 160, own - mainland(x, z)) * smoothstep(-900, -300, own));
  });

  return {
    level,
    islands,
    island,
    islets,
    islet,
    strip,
    inland,
    rocky,
    landward(x, z) {
      layAt(x, z);
      return lay.landward;
    },
  };
}

/** Whether a route goes round something, rather than there and back or from one place to another. */
function isRound(road: readonly Point[]): boolean {
  let twice = 0;
  let length = 0;
  for (let i = 0; i < road.length; i++) {
    const [a, b] = [road[i]!, road[(i + 1) % road.length]!];
    twice += a.x * b.z - b.x * a.z;
    if (i + 1 < road.length) length += Math.hypot(b.x - a.x, b.z - a.z);
  }
  const [first, last] = [road[0]!, road.at(-1)!];
  if (Math.hypot(first.x - last.x, first.z - last.z) > 0.04 * length) return false;
  // Next to a circle of that length.
  return (Math.abs(twice / 2) * 4 * Math.PI) / length ** 2 > 0.12;
}

/** The route with the coast before and after it: away from each other, from its two outermost points. */
function withCoastBeyond(road: readonly Point[]): Point[] {
  const middle = road.reduce((m, p) => ({ x: m.x + p.x / road.length, z: m.z + p.z / road.length }), { x: 0, z: 0 });
  const furthest = (from: { x: number; z: number }) =>
    road.reduce((best, p, i) => (away(p, from) > away(road[best]!, from) ? i : best), 0);
  let a = 0;
  let b = road.length - 1;
  // A route that comes back to where it began ends in the middle of its coast.
  if (away(road[a]!, road[b]!) < away(road[furthest(road[a]!)]!, road[a]!) * 0.5) {
    a = furthest(middle);
    b = furthest(road[a]!);
  }
  const [from, to] = [road[a]!, road[b]!];
  const long = Math.max(away(from, to), 1);
  const [ux, uz] = [(to.x - from.x) / long, (to.z - from.z) / long];
  const wing = (p: Point, way: number) =>
    [1200, ONWARD].map((d) => ({ x: p.x + ux * d * way, z: p.z + uz * d * way, y: mix(p.y, 14, 0.7) }));
  return [...wing(from, -1).reverse(), from, ...road, to, ...wing(to, 1)];
}

const away = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** Which side of the road is land. Water runs in over a grid from outside until it meets the road. */
class Sides {
  private readonly cell: number;
  private readonly x0: number;
  private readonly z0: number;
  private readonly nx: number;
  private readonly nz: number;
  /** 0 not reached: land, 1 the road, 2 sea. */
  private readonly grid: Uint8Array;
  /** For a coast without end: a point on it, and the direction the land is in. */
  private readonly coast: { x: number; z: number; ix: number; iz: number } | null = null;

  constructor(line: readonly Point[], road: readonly Point[]) {
    const open = line !== road;
    let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of road) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
    }
    const cell = Math.max(24, Math.max(x1 - x0, z1 - z0) / 500);
    const margin = cell * 6;
    this.cell = cell;
    this.x0 = x0 - margin;
    this.z0 = z0 - margin;
    this.nx = Math.ceil((x1 - x0 + 2 * margin) / cell);
    this.nz = Math.ceil((z1 - z0 + 2 * margin) / cell);
    this.grid = new Uint8Array(this.nx * this.nz);
    for (let i = 0; i + 1 < line.length; i++) this.wall(line[i]!, line[i + 1]!);

    if (open) {
      const [a, b] = [line[0]!, line.at(-1)!];
      const long = away(a, b);
      let [ix, iz] = [-(b.z - a.z) / long, (b.x - a.x) / long];
      // The land is where the road goes when it goes up. On a level road it is on the left, and the sea in view.
      const middle = road.reduce((m, p) => m + p.y / road.length, 0);
      const rise = road.reduce((sum, p) => sum + (p.y - middle) * ((p.x - a.x) * ix + (p.z - a.z) * iz), 0);
      const forward = Math.sign((b.x - a.x) * (road.at(-1)!.x - road[0]!.x) + (b.z - a.z) * (road.at(-1)!.z - road[0]!.z)) || 1;
      const spread = road.reduce((sum, p) => sum + Math.abs(p.y - middle), 0) * long * 0.01;
      const turn = Math.abs(rise) > spread ? Math.sign(rise) : -forward;
      [ix, iz] = [ix * turn, iz * turn];
      this.coast = { x: a.x, z: a.z, ix, iz };
    }
    this.flood();
  }

  private index(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / this.cell);
    const j = Math.floor((z - this.z0) / this.cell);
    return i < 0 || j < 0 || i >= this.nx || j >= this.nz ? -1 : j * this.nx + i;
  }

  private wall(a: Point, b: Point): void {
    const steps = Math.ceil(away(a, b) / (this.cell * 0.4)) + 1;
    for (let k = 0; k <= steps; k++) {
      const at = this.index(mix(a.x, b.x, k / steps), mix(a.z, b.z, k / steps));
      if (at >= 0) this.grid[at] = 1;
    }
  }

  private flood(): void {
    const { nx, nz, grid } = this;
    const stack: number[] = [];
    const wet = (i: number, j: number) => {
      const at = j * nx + i;
      if (grid[at] !== 0) return;
      grid[at] = 2;
      stack.push(at);
    };
    const edge = (i: number, j: number) => {
      if (this.outside(this.x0 + (i + 0.5) * this.cell, this.z0 + (j + 0.5) * this.cell) < 0) wet(i, j);
    };
    for (let i = 0; i < nx; i++) [0, nz - 1].forEach((j) => edge(i, j));
    for (let j = 0; j < nz; j++) [0, nx - 1].forEach((i) => edge(i, j));
    while (stack.length > 0) {
      const at = stack.pop()!;
      const i = at % nx;
      const j = (at - i) / nx;
      if (i > 0) wet(i - 1, j);
      if (i + 1 < nx) wet(i + 1, j);
      if (j > 0) wet(i, j - 1);
      if (j + 1 < nz) wet(i, j + 1);
    }
  }

  /** Beyond the grid: 1 on land, -1 at sea. */
  private outside(x: number, z: number): number {
    if (!this.coast) return -1;
    const { ix, iz } = this.coast;
    return (x - this.coast.x) * ix + (z - this.coast.z) * iz > 0 ? 1 : -1;
  }

  /** 1 on land, -1 at sea, 0 on the road. */
  at(x: number, z: number): number {
    const at = this.index(x, z);
    if (at < 0) return this.outside(x, z);
    return 1 - this.grid[at]!;
  }
}

/** Islands of rock and heath: some near enough to see their beaches, some on the horizon. */
function placeIslands(road: readonly Point[], mainland: (x: number, z: number) => number): Dome[] {
  const seed = Math.round(road.length * 7 + Math.abs(road[Math.floor(road.length / 3)]!.x)) % 100_000;
  const islands: Dome[] = [];
  const spread = Math.max(1, Math.floor(road.length / 40));
  for (let i = 0; i < road.length && islands.length < 60; i += spread) {
    for (let k = 0; k < 3; k++) {
      const dice = (salt: number) => hash2(i * 8 + k, seed, 700 + salt);
      const from = road[i]!;
      const angle = dice(0) * Math.PI * 2;
      const out = mix(500, 4300, dice(1) ** 1.3);
      const [x, z] = [from.x + Math.cos(angle) * out, from.z + Math.sin(angle) * out];
      const clear = -mainland(x, z);
      // The further out, the larger they may be.
      const long = Math.min(mix(70, 1250, dice(2) ** 2.2), clear * 0.46);
      if (clear < 330 || long < 55) continue;
      if (islands.some((o) => away(o, { x, z }) < o.long + long + mix(350, 900, dice(3)))) continue;
      islands.push({
        x, z, long, wide: long * mix(0.42, 0.75, dice(4)), turn: dice(5) * Math.PI,
        tall: Math.min(mix(0.09, 0.17, dice(6)) * long + 9, 75), seed: seed + i * 5 + k, range: false,
      });
    }
  }
  return islands;
}

/** Backs of bare granite, off beaches and not too far from the road. */
function placeIslets(
  road: readonly Point[],
  inland: (x: number, z: number) => number,
  rocky: (x: number, z: number) => number,
): Dome[] {
  const islets: Dome[] = [];
  for (let i = 0; i < road.length && islets.length < 40; i += 2) {
    const { x: rx, z: rz } = road[i]!;
    for (let k = 0; k < 4; k++) {
      const dice = (salt: number) => hash2(i * 8 + k, road.length, 740 + salt);
      const angle = dice(0) * Math.PI * 2;
      const out = mix(210, 620, dice(1));
      const [x, z] = [rx + Math.cos(angle) * out, rz + Math.sin(angle) * out];
      const clear = -inland(x, z);
      if (clear < 105 || clear > 300 || rocky(x, z) > 0.55) continue;
      if (islets.some((o) => away(o, { x, z }) < 760)) continue;
      const long = Math.min(mix(48, 105, dice(2)), clear * 0.62);
      islets.push({
        x, z, long, wide: long * mix(0.32, 0.5, dice(3)), turn: Math.atan2(rz - z, rx - x) + Math.PI / 2 + (dice(4) - 0.5) * 1.1,
        tall: long * mix(0.16, 0.24, dice(5)) + 3, seed: 5000 + i * 11 + k, range: false,
      });
    }
  }
  return islets;
}

function bspline(t: number, out: Float64Array): void {
  const s = 1 - t;
  out[0] = (s * s * s) / 6;
  out[1] = (3 * t * t * t - 6 * t * t + 4) / 6;
  out[2] = (3 * s * s * s - 6 * s * s + 4) / 6;
  out[3] = (t * t * t) / 6;
}
