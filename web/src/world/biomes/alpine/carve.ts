import { clamp, hash2, mix, noise2, smoothstep } from '../../noise';
import type { Gully, Massif, RidgePoint } from './massifs';

/**
 * The shape of a massif, as numbers only: this runs in a worker, see `quarry.ts`.
 *
 * Rock is a solid here, not a wall put together from parts. Upright joints cut
 * the plan of a massif into masses, those into pillars and those into ribs, each
 * a cell of a broken pattern that stands out or back and ends at a height of its
 * own. Level beds step the walls back as they rise. `carve` asks for every point
 * of a grid whether it is rock and draws one closed surface between yes and no.
 */
export interface Block {
  path: readonly RidgePoint[];
  length: number;
  seed: number;
  coarse: number;
  gullies: readonly Gully[];
  step?: true | undefined;
  /** Height of the land on a grid around the massif. */
  land: { x: number; z: number; step: number; across: number; heights: Float32Array };
}

export interface Rock {
  /** Relative to `middleOf` the massif. */
  position: Float32Array;
  /** Four bytes each, the last unused. */
  normal: Int8Array;
  /** How much sky it sees; hollow to standing out, 128 is flat; a number for its pillar; how close to the land. */
  relief: Uint8Array;
  index: Uint32Array;
}

export const middleOf = ({ path }: Pick<Massif, 'path'>): RidgePoint => path[path.length >> 1]!;

/** Metres between two points of the grid, for walls looked at from nearby. */
const CELL = 5;
/** How far the rock goes on below the land, which is lower a little further out and drawn roughly far away. */
export const ROOTS = 120;
/** The farthest that anything stands out from the outline that the plan has. */
export const MARGIN = 80;

/** One cell of a broken pattern in the plan. */
interface Shard {
  /** Which one, a whole number to draw random ones from. */
  id: number;
  /** From its middle, metres. */
  dx: number;
  dz: number;
  /** To the nearest joint, metres, and a number for that joint, the same from both sides. */
  edge: number;
  joint: number;
}

/** The cell of a pattern of irregular polygons that a place is in. */
function shard(x: number, z: number, size: number, seed: number, out: Shard, loose = 0.84, around = 2): void {
  const tight = (1 - loose) / 2;
  const px = x / size;
  const pz = z / size;
  const i = Math.floor(px);
  const j = Math.floor(pz);
  let nearest = Infinity;
  let [bi, bj, bx, bz] = [0, 0, 0, 0];
  for (let b = j - 1; b <= j + 1; b++) {
    for (let a = i - 1; a <= i + 1; a++) {
      const dx = a + tight + loose * hash2(a, b, seed) - px;
      const dz = b + tight + loose * hash2(a, b, seed + 1) - pz;
      const d = dx * dx + dz * dz;
      if (d >= nearest) continue;
      nearest = d;
      [bi, bj, bx, bz] = [a, b, dx, dz];
    }
  }
  let edge = Infinity;
  for (let b = bj - around; b <= bj + around; b++) {
    for (let a = bi - around; a <= bi + around; a++) {
      if (a === bi && b === bj) continue;
      const dx = a + tight + loose * hash2(a, b, seed) - px;
      const dz = b + tight + loose * hash2(a, b, seed + 1) - pz;
      const wx = dx - bx;
      const wz = dz - bz;
      // To the line halfway between the two middles.
      const d = ((dx + bx) * wx + (dz + bz) * wz) / (2 * Math.sqrt(wx * wx + wz * wz));
      if (d >= edge) continue;
      edge = d;
      out.joint = (Math.imul(a + bi, 7919) + b + bj) | 0;
    }
  }
  out.id = (Math.imul(bi, 7919) + bj) | 0;
  out.dx = -bx * size;
  out.dz = -bz * size;
  out.edge = edge * size;
}

interface Bed {
  top: number;
  /** How far its face stands behind the outline. */
  back: number;
  storey: number;
  /** How high up in its storey, 0 to 1. */
  share: number;
}

/** Thick banks that end in a ledge, with thin crumbling layers between them. All level. */
function bedsOf(seed: number, coarse: number, height: number, terrace: number): Bed[] {
  const beds: Bed[] = [];
  let top = 0;
  let step = 0;
  for (let i = 0, storey = 0, left = 3; top < height; i++) {
    const thin = --left <= 0;
    top += (thin ? 9 + 9 * hash2(i, seed, 811) : 13 + 44 * hash2(i, seed, 811) ** 1.8) * coarse;
    beds.push({ top, storey, share: 1, back: step + (thin ? 6 : 8 * hash2(i, seed, 812)) });
    if (!thin) continue;
    step += 9 + 34 * hash2(i, seed, 814) ** 2;
    // Halfway up many mountains, one ledge is wide enough for scree and turf.
    if (top > terrace) {
      step += 46 * Math.sqrt(coarse);
      terrace = Infinity;
    }
    storey++;
    left = 3 + Math.floor(hash2(storey, seed, 813) * 4);
  }
  for (const bed of beds) {
    const of = beds.filter((b) => b.storey === bed.storey);
    bed.share = (of.indexOf(bed) + 0.5) / of.length;
  }
  return beds;
}

/** `yield`s now and then, for where there is no worker to do this. */
export function* carve({ path, seed, coarse, gullies, step, land }: Block): Generator<void, Rock> {
  const cell = CELL * (coarse > 1 ? 2.5 : coarse < 1 ? 0.7 : 1);
  const middle = path[path.length >> 1]!;
  /** Some mountains are one great block, others fall apart into towers. */
  const calm = hash2(3, seed, 853) < 0.35 ? 1 : 0;

  // --- The grid ---
  let [x0, z0, x1, z1, tallest] = [Infinity, Infinity, -Infinity, -Infinity, 0];
  for (const p of path) {
    const reach = p.half + MARGIN;
    x0 = Math.min(x0, p.x - reach);
    x1 = Math.max(x1, p.x + reach);
    z0 = Math.min(z0, p.z - reach);
    z1 = Math.max(z1, p.z + reach);
    tallest = Math.max(tallest, p.tall);
  }
  const nx = Math.ceil((x1 - x0) / cell) + 2;
  const nz = Math.ceil((z1 - z0) / cell) + 2;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const p of path) {
    const ground = groundAt(land, p.x, p.z);
    lowest = Math.min(lowest, ground, groundAt(land, p.x + p.nx * p.half, p.z + p.nz * p.half), groundAt(land, p.x - p.nx * p.half, p.z - p.nz * p.half));
    highest = Math.max(highest, ground + p.tall * 1.45);
  }
  const y0 = lowest - ROOTS - 2 * cell;
  const ny = Math.ceil((highest - y0) / cell) + 3;
  const terrace = hash2(5, seed, 853) < 0.75 ? 60 + tallest * (0.25 + 0.25 * hash2(6, seed, 853)) : Infinity;
  const beds = bedsOf(seed, coarse, highest - lowest + 200, terrace);
  const bottom = lowest - 60;
  const storeys = beds.at(-1)!.storey + 1;

  // --- One column of the solid ---
  const mass: Shard = { id: 0, dx: 0, dz: 0, edge: 0, joint: 0 };
  const pillar: Shard = { ...mass };
  const rib: Shard = { ...mass };
  const near = { along: 0, across: 0, inside: 0, half: 0, tall: 0, nx: 0, nz: 0 };
  /** Metres inside the outline, by storey, before the beds step back. */
  const depth = new Float32Array(storeys);
  const ribs = new Int32Array(storeys);

  function locate(x: number, z: number): void {
    let most = -Infinity;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i]!;
      const b = path[i + 1]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
      const ox = x - a.x - dx * t;
      const oz = z - a.z - dz * t;
      const half = a.half + (b.half - a.half) * t;
      const inside = half - Math.sqrt(ox * ox + oz * oz);
      if (inside <= most) continue;
      most = inside;
      near.inside = inside;
      near.half = half;
      near.along = a.along + (b.along - a.along) * t;
      near.nx = a.nx + (b.nx - a.nx) * t;
      near.nz = a.nz + (b.nz - a.nz) * t;
      near.across = ox * near.nx + oz * near.nz;
      near.tall = a.tall + (b.tall - a.tall) * t;
    }
  }

  /** What is rock over one point of the plan, into `out`, above 0 inside. False if nothing is. */
  function column(x: number, z: number, out: Float32Array, from: number, stride: number): boolean {
    locate(x, z);
    if (near.inside < -MARGIN * 0.9) return false;
    const { along, across, half, tall } = near;
    const under = groundAt(land, x, z);
    // A step in a slope is as high as the land in front of it says.
    const down = step ? half - across : 0;
    const ground = step ? groundAt(land, x + near.nx * down, z + near.nz * down) : under;
    // Joints wander: straight ones would look sawn.
    const size = Math.sqrt(coarse);
    const wx = x + (15 * noise2(x / 95 + seed, z / 95) + 5 * noise2(x / 27, z / 27 + 9)) * size;
    const wz = z + (15 * noise2(x / 95, z / 95 - seed) + 5 * noise2(x / 27 + 5, z / 27)) * size;

    // Masses: large ones along the middle line, lower ones in front of them.
    const broad = Math.min(size, 1) * 150;
    const long = (calm ? 1.73 : 1.23) * broad;
    shard((along + (wx - x)) / long, (across + (wz - z)) / broad, 1, seed + 40, mass, 0.66);
    // Lengths in there are shares of a mass.
    // Not every joint between two of them has opened.
    const parts = hash2(mass.joint, seed, 47) < (calm ? 0.35 : 0.6);
    const cleft = parts ? mass.edge * broad : Infinity;
    const seat = mass.id;
    const centre = 1 - smoothstep(0.1, 0.85, Math.abs(across - mass.dz * broad) / half);
    const lottery = hash2(seat, seed, 41);
    // Some of them are plain faces, others are split into pillars all over.
    const split = 0.12 + 0.88 * hash2(seat, seed, 45) ** 1.3;
    const wild = clamp(split + 0.5 * noise2(wx / 150 + 7, wz / 150 + seed), 0.1, 1);
    let share = step
      ? 0.82 + 0.3 * lottery
      : calm
      ? 0.7 + 0.32 * centre + 0.1 * lottery
      : 0.36 + 0.34 * lottery + centre * (0.18 + 0.42 * hash2(seat, seed, 42));
    share += 0.12 * noise2(along / 330, seed);

    shard(wx, wz, 54 * size, seed + 50, pillar);
    const own = hash2(pillar.id, seed, 51);
    // A summit falls away towards its edges, pillar by pillar.
    let top = share * tall - own ** 2 * tall * 0.13 * split - 26 * smoothstep(40, 0, cleft);
    top += (pillar.dx * (hash2(pillar.id, seed, 52) - 0.5) + pillar.dz * (hash2(pillar.id, seed, 53) - 0.5)) * 0.9;

    // How far in: pillars stand out or back, their faces are turned, joints are open.
    let plan = near.inside + 34 * noise2(along / 210 + 3, seed + Math.sign(across) * 9) * size;
    plan += (own - 0.55) * 36 * size * wild;
    plan += (pillar.dx * (hash2(pillar.id, seed, 54) - 0.5) + pillar.dz * (hash2(pillar.id, seed, 55) - 0.5)) * (0.35 + 0.6 * wild);
    const open = hash2(pillar.id, seed, 56);
    const crease = (3 + 26 * open * wild) * size * smoothstep((7 + 8 * open) * size, 0, pillar.edge);
    let run = 0;
    for (const g of gullies) {
      if (g.side * across < 0) continue;
      const off = Math.abs(along - g.along + 14 * noise2(across / 50, g.along));
      if (off < g.wide) run = Math.max(run, g.deep * (1 - off / g.wide) ** 0.8);
    }
    plan -= run;
    top -= run * 0.8;

    // Deep inside, only the crest shows.
    const buried = Math.min(plan - tall * 0.45 - 60, cleft - tall * 0.12) > 0;
    for (let s = buried ? storeys - 1 : 0; s < storeys; s++) {
      // Joints of the smallest size reach only through one storey.
      shard(wx + s * 37.7, wz - s * 21.3, 17 * size, seed + 60, rib, 0.84, 1);
      const turn = hash2(rib.id, seed + s, 61);
      depth[s] = plan
        + (hash2(pillar.id, seed + s, 57) - 0.5) * 11 * size
        - crease * (0.15 + 1.2 * hash2(pillar.joint, seed + s, 59))
        + (turn - 0.5) * 8 * size
        + (rib.dx * (hash2(rib.id, seed + s, 62) - 0.5) + rib.dz * (hash2(rib.id, seed + s, 63) - 0.5)) * 0.9
        - 3.5 * size * smoothstep(4 * size, 0, rib.edge);
      ribs[s] = rib.id;
      if (s === storeys - 1) top -= turn ** 3 * 16 * size + (rib.dx * (turn - 0.5)) * 0.5;
    }
    top += ground;
    // Between two masses the mountain is open down to here.
    const floor = ground + tall * share * (calm ? 0.72 : 0.3 + 0.35 * hash2(seat, seed, 43));
    const dip = 14 * Math.sin(along / 700 + seed) + 5 * noise2(along / 70, across / 70 + seed);
    if (buried) depth.fill(depth[storeys - 1]!, 0, storeys - 1);
    const lean = 0.09 + 0.1 * hash2(seat, seed, 44);
    const ledges = mix(0.4, 1.6, hash2(seat, seed, 46));
    const deep = under - ROOTS;

    let b = 0;
    let any = false;
    /** The highest rock so far. */
    let held = Infinity;
    for (let k = 0; k < ny; k++) {
      const y = y0 + k * cell;
      const level = y - bottom + dip;
      while (b + 1 < beds.length && beds[b]!.top < level) b++;
      const bed = beds[b]!;
      const s = bed.storey;
      const up = Math.max(y - ground, -40);
      // Here and there all has come off below a bed that held.
      const fallen = bed.share < 1.7 * hash2(ribs[s]!, s, seed + 64) - 0.9 ? 5 * size : 0;
      // However high a mountain is, its walls don't meet in an edge.
      const back = bed.back * ledges + Math.max(up, 0) * lean;
      let d = depth[s]! - back / (1 + back / half) - fallen;
      const above = y - floor;
      const parted = cleft - 5 * size - Math.max(above, 0) * 0.1 + Math.max(-above, 0) * 0.7;
      if (parted < d) d = parted;
      // Crests are broken off and worn, not cut, and what is thin up there has long since come down.
      const left = top - y - 62 * size * smoothstep(34 * size, 3 * size, d);
      if (left < d) d = left;
      const root = y - deep;
      if (root < d) d = root;
      // What juts out far above the rock below it has broken off.
      if (d > 0 && y - held > 16 * size + cell) d = -0.5 * cell;
      out[from + k * stride] = d;
      if (d <= 0) continue;
      any = true;
      held = y;
    }
    return any;
  }

  // --- The surface ---
  const points: number[] = [];
  const faces: number[] = [];
  const slab = nx * ny;
  let here = new Float32Array(slab).fill(-9);
  let next = new Float32Array(slab).fill(-9);
  let after = new Float32Array(slab).fill(-9);
  let idsBefore = new Int32Array(slab).fill(-1);
  let ids = new Int32Array(slab).fill(-1);
  /** 1 where there is rock, and which columns may have any. */
  let solidHere = new Uint8Array(slab);
  let solidNext = new Uint8Array(slab);
  let solidAfter = new Uint8Array(slab);
  let [fromHere, toHere, fromNext, toNext, fromAfter, toAfter] = [nx, 0, nx, 0, nx, 0];
  /** The highest rock over each point of the plan. */
  const roof = new Float32Array(nx * nz).fill(-Infinity);
  // `after` is one row ahead, to know the neighbours of `next`.
  for (let k = -1; k < nz; k++) {
    [here, next, after] = [next, after, here];
    [solidHere, solidNext, solidAfter] = [solidNext, solidAfter, solidHere];
    [fromHere, toHere, fromNext, toNext, fromAfter, toAfter] = [fromNext, toNext, fromAfter, toAfter, nx, 0];
    after.fill(-9);
    solidAfter.fill(0);
    if (k + 2 < nz - 1) {
      for (let i = 1; i < nx - 1; i++) {
        if (!column(x0 + (i - 1) * cell, z0 + (k + 1) * cell, after, i, nx)) continue;
        fromAfter = Math.min(fromAfter, i);
        toAfter = i + 1;
        let top = 0;
        for (let j = 0; j < ny; j++) {
          if (after[j * nx + i]! <= 0) continue;
          solidAfter[j * nx + i] = 1;
          top = j;
        }
        roof[(k + 2) * nx + i] = y0 + top * cell;
      }
    }
    if (k < 0) continue;
    // Needles as thin as the grid don't stand.
    for (let j = 0; j < ny; j++) {
      for (let o = j * nx + fromNext; o < j * nx + toNext; o++) {
        if (!solidNext[o] || solidNext[o - 1]! + solidNext[o + 1]! + solidHere[o]! + solidAfter[o]! > 1) continue;
        solidNext[o] = 0;
        next[o] = -0.5 * cell;
      }
    }
    [idsBefore, ids] = [ids, idsBefore];
    ids.fill(-1);
    const first = Math.max(Math.min(fromHere, fromNext) - 1, 0);
    const last = Math.min(Math.max(toHere, toNext) + 1, nx - 1);
    for (let j = 0; j + 1 < ny; j++) {
      let right = 0;
      for (let i = first; i < last; i++) {
        const o = j * nx + i;
        const left = i === first ? 0 : right;
        right = solidHere[o + 1]! + solidHere[o + nx + 1]! + solidNext[o + 1]! + solidNext[o + nx + 1]!;
        if (left + right === 0 || left + right === 8) continue;
        const v0 = here[o]!;
        const v1 = here[o + 1]!;
        const v2 = here[o + nx]!;
        const v3 = here[o + nx + 1]!;
        const v4 = next[o]!;
        const v5 = next[o + 1]!;
        const v6 = next[o + nx]!;
        const v7 = next[o + nx + 1]!;
        // In the middle of where the edges of the cell go through the surface.
        let [sx, sy, sz, n] = [0, 0, 0, 0];
        const cut = (a: number, b: number, ax: number, ay: number, az: number, axis: number) => {
          if (a > 0 === b > 0) return;
          const t = clamp(a / (a - b), 0.02, 0.98);
          sx += ax + (axis === 0 ? t : 0);
          sy += ay + (axis === 1 ? t : 0);
          sz += az + (axis === 2 ? t : 0);
          n++;
        };
        cut(v0, v1, 0, 0, 0, 0); cut(v2, v3, 0, 1, 0, 0); cut(v4, v5, 0, 0, 1, 0); cut(v6, v7, 0, 1, 1, 0);
        cut(v0, v2, 0, 0, 0, 1); cut(v1, v3, 1, 0, 0, 1); cut(v4, v6, 0, 0, 1, 1); cut(v5, v7, 1, 0, 1, 1);
        cut(v0, v4, 0, 0, 0, 2); cut(v1, v5, 1, 0, 0, 2); cut(v2, v6, 0, 1, 0, 2); cut(v3, v7, 1, 1, 0, 2);
        ids[o] = points.length / 3;
        points.push(x0 + (i - 1 + sx / n) * cell, y0 + (j + sy / n) * cell, z0 + (k - 1 + sz / n) * cell);
        // A face for each edge that starts at this corner and goes through.
        const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
          // Along the shorter diagonal.
          const far = (p: number, q: number) =>
            (points[p * 3]! - points[q * 3]!) ** 2 + (points[p * 3 + 1]! - points[q * 3 + 1]!) ** 2 + (points[p * 3 + 2]! - points[q * 3 + 2]!) ** 2;
          if (!flip) [b, d] = [d, b];
          if (far(a, c) < far(b, d)) faces.push(a, b, c, a, c, d);
          else faces.push(a, b, d, b, c, d);
        };
        if (v0 > 0 !== v1 > 0 && j > 0) quad(ids[o]!, ids[o - nx]!, idsBefore[o - nx]!, idsBefore[o]!, v0 > 0);
        if (v0 > 0 !== v2 > 0 && i > 0) quad(ids[o]!, idsBefore[o]!, idsBefore[o - 1]!, ids[o - 1]!, v0 > 0);
        if (v0 > 0 !== v4 > 0 && i > 0 && j > 0) quad(ids[o]!, ids[o - 1]!, ids[o - nx - 1]!, ids[o - nx]!, v0 > 0);
      }
    }
    if (k % 4 === 3) yield;
  }
  return yield* finish();

  /** Bends and roughens the surface, thins it out where nobody looks, and shades it. */
  function* finish(): Generator<void, Rock> {
    const count = points.length / 3;
    const position = new Float32Array(points);
    const held = yield* standing(position);
    const size = Math.sqrt(coarse);
    /** Points of the finished mesh, by point of the raw one. */
    const target = new Int32Array(count);
    const groups = new Map<number, number>();
    const pillars = new Float32Array(count);
    const lands = new Float32Array(count);
    let kept = 0;
    for (let v = 0; v < count; v++) {
      if (v % 4000 === 0) yield;
      const x = position[v * 3]!;
      const y = position[v * 3 + 1]!;
      const z = position[v * 3 + 2]!;
      locate(x, z);
      const ground = groundAt(land, x, z);
      lands[v] = ground;
      // Seen from the road there is only the front, and nothing of the roots.
      const behind = !step && near.across < -0.25 * near.half && near.inside < 0.75 * near.half;
      const thin = y < ground - 45 ? 12 : y < ground - 16 ? 4 : behind ? 5 : 1;
      if (!held[v]) continue;
      if (thin === 1) target[v] = kept++;
      else {
        const g = thin * cell;
        const key = (Math.floor((x - x0) / g) * 2048 + Math.floor((z - z0) / g)) * 4096 + Math.floor((y - y0) / g) * 16 + thin;
        let group = groups.get(key);
        if (group === undefined) groups.set(key, (group = kept++));
        target[v] = group;
      }
      // Joints lean and bend with the height, and every face is rough.
      const bend = 6 * size;
      position[v * 3] = x + bend * noise2(y / 140, x / 190 + seed) + 1.6 * size * noise2(x / 11 + y / 23, z / 11);
      position[v * 3 + 1] = y + 1.8 * size * noise2(x / 13, z / 13 + y / 17);
      position[v * 3 + 2] = z + bend * noise2(y / 140 + 40, z / 190 - seed) + 1.6 * size * noise2(z / 11 - y / 23, x / 11 + 7);
      shard(x, z, 54 * size, seed + 50, pillar);
      pillars[v] = hash2(pillar.id, seed, 58);
    }
    const out = new Float32Array(kept * 3);
    const members = new Uint32Array(kept);
    const tone = new Float32Array(kept);
    const grounds = new Float32Array(kept);
    for (let v = 0; v < count; v++) {
      if (!held[v]) continue;
      const t = target[v]!;
      members[t]!++;
      for (let c = 0; c < 3; c++) out[t * 3 + c]! += position[v * 3 + c]!;
      tone[t]! += pillars[v]!;
      grounds[t]! += lands[v]!;
    }
    for (let t = 0; t < kept; t++) {
      const n = members[t]!;
      for (let c = 0; c < 3; c++) out[t * 3 + c]! /= n;
      tone[t]! /= n;
      grounds[t]! /= n;
    }
    yield;
    let used = 0;
    const index = new Uint32Array(faces.length);
    const normals = new Float32Array(kept * 3);
    for (let f = 0; f < faces.length; f += 3) {
      const a = target[faces[f]!]!;
      const b = target[faces[f + 1]!]!;
      const c = target[faces[f + 2]!]!;
      if (!held[faces[f]!]) continue;
      if (a === b || b === c || a === c) continue;
      index[used++] = a;
      index[used++] = b;
      index[used++] = c;
      const ux = out[b * 3]! - out[a * 3]!;
      const uy = out[b * 3 + 1]! - out[a * 3 + 1]!;
      const uz = out[b * 3 + 2]! - out[a * 3 + 2]!;
      const vx = out[c * 3]! - out[a * 3]!;
      const vy = out[c * 3 + 1]! - out[a * 3 + 1]!;
      const vz = out[c * 3 + 2]! - out[a * 3 + 2]!;
      const mx = uy * vz - uz * vy;
      const my = uz * vx - ux * vz;
      const mz = ux * vy - uy * vx;
      for (const p of [a, b, c]) {
        normals[p * 3]! += mx;
        normals[p * 3 + 1]! += my;
        normals[p * 3 + 2]! += mz;
      }
    }
    yield;
    // How far a point stands out from the ones around it.
    const mean = new Float32Array(kept * 3);
    const around = new Uint16Array(kept);
    for (let f = 0; f < used; f++) {
      const a = index[f]!;
      const b = index[f % 3 === 2 ? f - 2 : f + 1]!;
      for (let c = 0; c < 3; c++) mean[a * 3 + c]! += out[b * 3 + c]!;
      around[a]!++;
    }
    const normal = new Int8Array(kept * 4);
    const relief = new Uint8Array(kept * 4);
    for (let v = 0; v < kept; v++) {
      if (v % 4000 === 0) yield;
      const l = Math.hypot(normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!) || 1;
      const ax = normals[v * 3]! / l;
      const ay = normals[v * 3 + 1]! / l;
      const az = normals[v * 3 + 2]! / l;
      normal[v * 4] = Math.round(ax * 127);
      normal[v * 4 + 1] = Math.round(ay * 127);
      normal[v * 4 + 2] = Math.round(az * 127);
      const x = out[v * 3]!;
      const y = out[v * 3 + 1]!;
      const z = out[v * 3 + 2]!;
      const n = around[v] || 1;
      const stands = (x - mean[v * 3]! / n) * ax + (y - mean[v * 3 + 1]! / n) * ay + (z - mean[v * 3 + 2]! / n) * az;
      relief[v * 4] = 255 * skyAt(x, y, z, ax, ay, az);
      relief[v * 4 + 1] = clamp(128 + (stands / cell) * 260, 0, 255);
      relief[v * 4 + 2] = 255 * tone[v]!;
      relief[v * 4 + 3] = 255 * smoothstep(70, 0, y - grounds[v]!);
    }
    for (let v = 0; v < kept; v++) {
      out[v * 3]! -= middle.x;
      out[v * 3 + 2]! -= middle.z;
    }
    return { position: out, normal, relief, index: index.slice(0, used) };
  }

  /** Which points belong to rock that goes down into the land: splinters that hang in the air are left out. */
  function* standing(position: Float32Array): Generator<void, Uint8Array> {
    const count = position.length / 3;
    const leader = Uint32Array.from({ length: count }, (_, i) => i);
    const lead = (v: number): number => {
      while (leader[v] !== v) v = leader[v] = leader[leader[v]!]!;
      return v;
    };
    for (let f = 0; f < faces.length; f += 3) {
      const a = lead(faces[f]!);
      leader[lead(faces[f + 1]!)] = a;
      leader[lead(faces[f + 2]!)] = a;
    }
    yield;
    const grounded = new Uint8Array(count);
    for (let v = 0; v < count; v++) {
      if (position[v * 3 + 1]! < groundAt(land, position[v * 3]!, position[v * 3 + 2]!) - 60) grounded[lead(v)] = 1;
    }
    return grounded.map((_, v) => grounded[lead(v)]!);
  }

  /** Share of the sky that a face at a place sees over the rock around it, 0 to 1. */
  function skyAt(x: number, y: number, z: number, ax: number, ay: number, az: number): number {
    let seen = 0;
    let all = 0;
    for (const [dx, dz] of COMPASS) {
      let rise = 0;
      for (const far of [11, 24, 50, 105]) {
        const i = Math.round((x + dx * far - x0) / cell) + 1;
        const k = Math.round((z + dz * far - z0) / cell) + 1;
        if (i < 0 || k < 0 || i >= nx || k >= nz) continue;
        const over = roof[k * nx + i]! - y - 3;
        if (over > rise * far) rise = over / far;
      }
      // Sine of the angle up to which rock is in the way.
      const sine = rise / Math.sqrt(1 + rise * rise);
      // Two parts of the sky in that direction, low and high.
      for (const [up, out] of SKY) {
        const facing = ax * dx * out + ay * up + az * dz * out;
        if (facing <= 0) continue;
        all += facing;
        seen += facing * smoothstep(up + 0.3, up - 0.3, sine);
      }
    }
    // A face that looks down sees only what the land throws back.
    return (all > 0 ? seen / all : 0) * mix(1, 0.4, smoothstep(0, -0.8, ay));
  }
}

const COMPASS = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)] as const);
/** Sine and cosine of heights over the horizon. */
const SKY = [[0.26, 0.97], [0.64, 0.77], [0.94, 0.34]] as const;

export function groundAt({ x, z, step, across, heights }: Block['land'], px: number, pz: number): number {
  const down = heights.length / across;
  const u = clamp((px - x) / step, 0, across - 1.001);
  const v = clamp((pz - z) / step, 0, down - 1.001);
  const i = Math.floor(u);
  const j = Math.floor(v);
  const at = j * across + i;
  return mix(mix(heights[at]!, heights[at + 1]!, u - i), mix(heights[at + across]!, heights[at + across + 1]!, u - i), v - j);
}
