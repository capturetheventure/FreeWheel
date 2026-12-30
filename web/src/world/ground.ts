import { emptySample, type Route } from '../route/route';
import { BIOMES } from './biomes';
import type { Biome, Land } from './biomes/biome';
import { corridorOf, ROAD_CLEARANCE } from './dimensions';
import { clamp, mix, smoothstep } from './noise';

/** The shape of the land and what covers it, as functions. No three.js, no meshes. */
export interface Ground {
  biome: Biome;
  /** Height above sea level where the last trees stand; infinite if trees grow everywhere. */
  treeline: number;
  height(x: number, z: number): number;
  /** Metres to the road's centre line; `REACH` when it is further than that. */
  roadDistance(x: number, z: number): number;
  /** Whether the road comes within `margin` metres of a box. Used to choose detail. */
  roadNear(minX: number, minZ: number, size: number, margin: number): boolean;
  /**
   * How wooded a place is, 0 (open) to 1 (closed forest). `y` is its height
   * and `flatness` the vertical part of its normal.
   */
  wood(x: number, z: number, y: number, flatness: number): number;
  /** How much a place is farmland, 0 to 1. */
  farm(x: number, z: number, flatness: number, wood: number): number;
  /** How much of a place is loose stones, 0 to 1. */
  scree(x: number, z: number, y: number): number;
  land: Land;
  /** Cuts or fills the land for a way that leads off the road. From then on `height` has it. */
  grade(ramp: Ramp): void;
}

/** A straight way at an even slope, between banks. */
export interface Ramp {
  from: { x: number; y: number; z: number };
  to: { x: number; y: number; z: number };
  /** Half its width. */
  half: number;
  /** Radius of the level place at its end, if there is one. */
  yard: number;
}

const SAMPLE_SPACING = 6;
/** Road samples further away than this don't shape the ground directly. */
export const REACH = 120;
/** Steepest bank of an embankment, rise over run: about 32 degrees. Cuttings are up to the biome. */
const BANK = 0.62;
/** Two bits of road further apart than this along the route are separate roads. */
const SEPARATE = 60;
const COARSE_SAMPLES = 800;
/** Spacing of the cached grid that the general lie of the land is read from. */
const LIE_CELL = 48;

/**
 * The land exists first: hills and valleys around the general height of the
 * route. The road is then built through it the way engineers do. In a corridor
 * the ground is level with the road; beside it, banks no steeper than `BANK`
 * lead up (a cutting) or down (an embankment) to the natural ground. Because
 * the land's own height comes from the road's, this fits any route. What the
 * natural ground is like is up to the biome.
 */
export function createGround(route: Route): Ground {
  const biome = BIOMES[route.biome];
  const corridor = corridorOf(biome.road.halfWidth);
  // Extend open routes a little, matching the road mesh.
  const lead = route.isLoop ? 0 : 60;
  const count = Math.max(2, Math.ceil((route.length + 2 * lead) / SAMPLE_SPACING)) + 1;
  const px = new Float64Array(count);
  const pz = new Float64Array(count);
  const py = new Float64Array(count);
  const step = (route.length + 2 * lead) / (count - 1);
  const sample = emptySample();
  let lowest = Infinity;
  let highest = -Infinity;
  for (let i = 0; i < count; i++) {
    route.sample(i === count - 1 && route.isLoop ? 0 : i * step - lead, sample);
    px[i] = sample.east;
    pz[i] = -sample.north;
    py[i] = sample.elevation - ROAD_CLEARANCE;
    lowest = Math.min(lowest, py[i]!);
    highest = Math.max(highest, py[i]!);
  }

  const land = biome.land(route, lowest, highest);

  const grid = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    // One road, also where the route takes it twice.
    if (i < count - 1 && route.before((i + 0.5) * step - lead)) continue;
    const key = cellKey(Math.floor(px[i]! / REACH), Math.floor(pz[i]! / REACH));
    const cell = grid.get(key);
    if (cell) cell.push(i);
    else grid.set(key, [i]);
  }

  const stride = Math.max(1, Math.floor(count / COARSE_SAMPLES));
  const softening = Math.max(50, stride * step) ** 2;

  /**
   * Which side of the road is uphill, going by where the rest of it runs: 1 if
   * the right-hand one, -1 if the left-hand one, and in between where neither.
   * With the direction across the road, times that.
   */
  const upX = new Float64Array(count);
  const upZ = new Float64Array(count);
  if (land.hillside) {
    for (let k = 0; k < count; k += stride) {
      const next = Math.min(k + 1, count - 1);
      const length = Math.hypot(px[next]! - px[next - 1]!, pz[next]! - pz[next - 1]!) || 1;
      const rightX = -(pz[next]! - pz[next - 1]!) / length;
      const rightZ = (px[next]! - px[next - 1]!) / length;
      let rise = 0;
      let run = 0;
      for (let j = 0; j < count; j += stride) {
        const dx = px[j]! - px[k]!;
        const dz = pz[j]! - pz[k]!;
        const across = dx * rightX + dz * rightZ;
        const d2 = dx * dx + dz * dz + 300 ** 2;
        const w = 1 / (d2 * Math.sqrt(d2)); // a power of 1.5 is many times slower
        rise += w * across * (py[j]! - py[k]!);
        run += w * across * across;
      }
      const side = clamp((rise / (run + 1e-9)) * 18, -1, 1);
      upX[k] = rightX * side;
      upZ[k] = rightZ * side;
    }
  }

  /** Road heights averaged by closeness, the distance to the road, and how far uphill of it, on a grid. */
  const lie = new Map<number, { height: number; distance: number; uphill: number }>();
  function lieAt(i: number, j: number) {
    const key = cellKey(i, j);
    let node = lie.get(key);
    if (node) return node;
    const x = i * LIE_CELL;
    const z = j * LIE_CELL;
    let weights = 0;
    let sum = 0;
    let uphill = 0;
    let nearest = Infinity;
    for (let k = 0; k < count; k += stride) {
      const d2 = (x - px[k]!) ** 2 + (z - pz[k]!) ** 2;
      const w = 1 / ((d2 + softening) * Math.sqrt(d2 + softening));
      weights += w;
      sum += w * py[k]!;
      uphill += w * ((x - px[k]!) * upX[k]! + (z - pz[k]!) * upZ[k]!);
      if (d2 < nearest) nearest = d2;
    }
    node = { height: sum / weights, distance: Math.sqrt(nearest), uphill: uphill / weights };
    lie.set(key, node);
    return node;
  }

  /** General height of the land and distance to the road at a place, into `lay`. */
  function layAt(x: number, z: number): void {
    // Cubic B-spline over the grid: smooth, so the grid never shows.
    const gx = x / LIE_CELL;
    const gz = z / LIE_CELL;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    bspline(gx - i, wx);
    bspline(gz - j, wz);
    let base = 0;
    let away = 0;
    let uphill = 0;
    for (let b = 0; b < 4; b++) {
      for (let a = 0; a < 4; a++) {
        const node = lieAt(i + a - 1, j + b - 1);
        const w = wx[a]! * wz[b]!;
        base += w * node.height;
        away += w * node.distance;
        uphill += w * node.uphill;
      }
    }
    lay.base = base;
    lay.away = away;
    lay.uphill = uphill;
  }
  const lay = { base: 0, away: 0, uphill: 0 };

  /** The land as it would be without the road. */
  function natural(x: number, z: number): number {
    layAt(x, z);
    return land.height(x, z, lay.base, lay.away) + slopeHere();
  }
  /** What the slope the road runs along adds at the place `layAt` was last asked about. */
  const slopeHere = () => land.hillside?.(lay.uphill) ?? 0;
  /** The same on the road itself, by sample, computed when first needed. */
  const slopeOn = new Float64Array(count).fill(land.hillside ? NaN : 0);
  function slopeOnRoad(i: number): number {
    if (Number.isNaN(slopeOn[i]!)) {
      layAt(px[i]!, pz[i]!);
      slopeOn[i] = slopeHere();
    }
    return slopeOn[i]!;
  }

  const ramps = new Map<number, Ramp[]>();
  function grade(ramp: Ramp): void {
    // Banks reach a little further than the way itself.
    const out = 12 + Math.max(ramp.yard, ramp.half);
    const [a, b] = [ramp.from, ramp.to];
    for (let i = Math.floor((Math.min(a.x, b.x) - out) / REACH); i * REACH <= Math.max(a.x, b.x) + out; i++) {
      for (let j = Math.floor((Math.min(a.z, b.z) - out) / REACH); j * REACH <= Math.max(a.z, b.z) + out; j++) {
        const key = cellKey(i, j);
        ramps.set(key, [...(ramps.get(key) ?? []), ramp]);
      }
    }
  }

  function height(x: number, z: number): number {
    let y = shaped(x, z);
    if (ramps.size === 0) return y;
    for (const { from, to, half, yard } of ramps.get(cellKey(Math.floor(x / REACH), Math.floor(z / REACH))) ?? []) {
      const [dx, dz] = [to.x - from.x, to.z - from.z];
      const length2 = dx * dx + dz * dz;
      const along = ((x - from.x) * dx + (z - from.z) * dz) / length2;
      // Next to the road everything is level already.
      if (along < 0) continue;
      const t = Math.min(along, 1);
      const beside = Math.hypot(x - from.x - dx * t, z - from.z - dz * t) - half;
      const round = Math.hypot(x - to.x, z - to.z) - yard;
      const outside = Math.max(Math.min(beside, round), 0);
      if (outside > 12) continue;
      const level = round < beside ? to.y : mix(from.y, to.y, t);
      y = clamp(y, level - BANK * outside, level + BANK * outside);
    }
    return y;
  }

  /** The land with the road built through it. */
  function shaped(x: number, z: number): number {
    const cx = Math.floor(x / REACH);
    const cz = Math.floor(z / REACH);

    let nearestD2 = REACH * REACH;
    let nearestS = 0;
    let nearestY = 0;
    let weights = 0;
    let sum = 0;
    let slopes = 0;
    // How low and how high the ground may be, given every road nearby.
    let floor = -Infinity;
    let ceiling = Infinity;
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        const cell = grid.get(cellKey(gx, gz));
        if (!cell) continue;
        for (const i of cell) {
          if (i === count - 1) continue;
          project(i, x, z);
          const { d2, s, y } = projected;
          if (d2 >= REACH * REACH) continue;
          const d = Math.sqrt(d2);
          const outside = Math.max(d - corridor, 0);
          const w = (1 - d / REACH) ** 2 / (outside * outside + 0.01);
          weights += w;
          sum += w * y;
          if (land.hillside) slopes += w * slopeOnRoad(i);
          // The last stretch opens up, so the limits vanish smoothly at REACH.
          const room = 300 * smoothstep(0.55 * REACH, REACH, d);
          const lowest = y - BANK * outside - room;
          const highest = y + land.cut * outside + room;
          if (lowest > floor) floor = lowest;
          if (highest < ceiling) ceiling = highest;
          if (d2 < nearestD2) {
            nearestD2 = d2;
            nearestS = s;
            nearestY = y;
          }
        }
      }
    }
    if (weights === 0) return natural(x, z);

    const outside = Math.sqrt(nearestD2) - corridor;
    let level = nearestY;
    if (outside < 4) {
      // Where two stretches of road run side by side, the lower one wins, so
      // that neither is buried.
      level = Math.min(nearestY, lowerNeighbour(x, z, cx, cz, nearestS));
      if (outside <= 0) return level;
    }

    const between = sum / weights;
    let result: number;
    if (floor <= ceiling) {
      const free = natural(x, z);
      const give = land.ease[free > between ? 0 : 1] * (1 - smoothstep(0.08, 0.97, Math.sqrt(nearestD2) / REACH));
      // The slope across the road stays, beginning at the road; only what else is in its way gives.
      const begins = (slopes / weights) * (1 - smoothstep(0.35, 0.97, Math.sqrt(nearestD2) / REACH));
      const slope = give > 0 ? slopeHere() - begins : 0;
      result = softClamp(mix(free, between + slope, give), floor, ceiling);
    } else {
      // Too steep for banks, as between the legs of a switchback: go straight
      // from one road to the other.
      result = mix((floor + ceiling) / 2, between, smoothstep(0, 4, floor - ceiling));
    }
    return outside < 4 ? mix(level, result, smoothstep(0, 4, outside)) : result;
  }

  function lowerNeighbour(x: number, z: number, cx: number, cz: number, s: number): number {
    let low = Infinity;
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (const i of grid.get(cellKey(gx, gz)) ?? []) {
          if (i === count - 1) continue;
          project(i, x, z);
          if (projected.d2 > corridor * corridor || projected.y >= low) continue;
          if (alongRoute(projected.s, s) > SEPARATE) low = projected.y;
        }
      }
    }
    return low;
  }

  function roadDistance(x: number, z: number): number {
    const cx = Math.floor(x / REACH);
    const cz = Math.floor(z / REACH);
    let nearest = REACH * REACH;
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (const i of grid.get(cellKey(gx, gz)) ?? []) {
          if (i === count - 1) continue;
          project(i, x, z);
          if (projected.d2 < nearest) nearest = projected.d2;
        }
      }
    }
    return Math.sqrt(nearest);
  }

  function alongRoute(a: number, b: number): number {
    const d = Math.abs(a - b);
    return route.isLoop ? Math.min(d, route.length - d) : d;
  }

  const wx = new Float64Array(4);
  const wz = new Float64Array(4);
  const projected = { d2: 0, s: 0, y: 0 };

  /** Nearest point on road segment `i` to (x, z), into `projected`. */
  function project(i: number, x: number, z: number): void {
    const ax = px[i]!;
    const az = pz[i]!;
    const dx = px[i + 1]! - ax;
    const dz = pz[i + 1]! - az;
    const length2 = dx * dx + dz * dz;
    const t =
      length2 === 0 ? 0 : clamp(((x - ax) * dx + (z - az) * dz) / length2, 0, 1);
    projected.d2 = (x - ax - dx * t) ** 2 + (z - az - dz * t) ** 2;
    projected.s = (i + t) * step;
    projected.y = mix(py[i]!, py[i + 1]!, t);
  }

  function roadNear(minX: number, minZ: number, size: number, margin: number): boolean {
    // Samples are SAMPLE_SPACING apart: widen by half that to not miss the road between.
    const m = margin + SAMPLE_SPACING / 2;
    const x0 = minX - m;
    const z0 = minZ - m;
    const x1 = minX + size + m;
    const z1 = minZ + size + m;
    for (let gz = Math.floor(z0 / REACH); gz <= Math.floor(z1 / REACH); gz++) {
      for (let gx = Math.floor(x0 / REACH); gx <= Math.floor(x1 / REACH); gx++) {
        for (const i of grid.get(cellKey(gx, gz)) ?? []) {
          if (px[i]! >= x0 && px[i]! <= x1 && pz[i]! >= z0 && pz[i]! <= z1) return true;
        }
      }
    }
    return false;
  }

  return {
    biome,
    treeline: land.treeline,
    grade,
    height,
    roadDistance,
    roadNear,
    wood(x, z, y, flatness) {
      layAt(x, z);
      return land.wood(x, z, y, flatness, lay.away);
    },
    farm: land.farm,
    scree(x, z, y) {
      layAt(x, z);
      return land.scree(x, z, y, lay.away);
    },
    land,
  };
}

/** Clamps with rounded corners, so banks don't meet the land in a crease. */
function softClamp(x: number, lo: number, hi: number): number {
  const r = Math.min(2.5, (hi - lo) / 4);
  if (r < 1e-6) return lo;
  if (x < lo + r) {
    const t = clamp((x - lo + r) / (2 * r), 0, 1);
    return lo + r * t * t;
  }
  if (x > hi - r) {
    const t = clamp((hi + r - x) / (2 * r), 0, 1);
    return hi - r * t * t;
  }
  return x;
}

function bspline(t: number, out: Float64Array): void {
  const s = 1 - t;
  out[0] = (s * s * s) / 6;
  out[1] = (3 * t * t * t - 6 * t * t + 4) / 6;
  out[2] = (3 * s * s * s - 6 * s * s + 4) / 6;
  out[3] = (t * t * t) / 6;
}

function cellKey(x: number, z: number): number {
  return (x + 32768) * 65536 + (z + 32768);
}
