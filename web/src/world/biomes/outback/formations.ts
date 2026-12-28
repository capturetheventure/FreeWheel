import type { Route } from '../../../route/route';
import { clamp, hash2, mix, noise2, randomStream } from '../../noise';

/**
 * Where rock rises out of the plain: single domes and clusters of them near the
 * road, and low flat-topped ranges far off. Plain numbers; `domes.ts` gives
 * them a surface.
 */

/** One rounded body of rock, wider than high. */
export interface Dome {
  x: number;
  z: number;
  /** Half its length and width, metres, before its outline wanders. */
  long: number;
  wide: number;
  /** Direction of its length, radians from x towards z. */
  turn: number;
  tall: number;
  seed: number;
  /** A range with a level top, seen from kilometres away only. */
  range: boolean;
}

/** Nothing rises closer to the road, metres from the middle of it to the foot of the rock. */
export const FROM_ROAD = 230;
/** The outline reaches at most this much further than `long` and `wide` say. */
export const WANDER = 1.24;
/** Where the evening sun stands, degrees: rock there would lay the road in shadow. */
const EVENING = (262 * Math.PI) / 180;
/** However long a ride is. */
const MOST = 26;

interface Place {
  x: number;
  z: number;
  score: number;
  clear: number;
  /** Towards the nearest bit of road. */
  towards: number;
}

export function placeFormations(route: Route): Dome[] {
  const road: { x: number; z: number }[] = [];
  const step = Math.max(60, route.length / 1200);
  for (let d = 0; d < route.length; d += step) {
    const s = route.sample(d);
    road.push({ x: s.east, z: -s.north });
  }
  const seed = Math.round(route.length) + 3;
  const domes: Dome[] = [];
  const near = choose(road, seed, 240, 2600, 2700, Math.min(Math.ceil(route.length / 2600) + 2, MOST), (clear, x, z, towards) => {
    if (clear < FROM_ROAD + 260) return 0;
    // Best where the road goes round it, at a distance that lets it fill the view.
    const round = around(road, x, z);
    // The more room there is, the larger it can be.
    const fits = clear < 900 ? 0.3 + (0.7 * clear) / 900 : Math.max(1 - (clear - 900) / 1900, 0);
    // As seen from the road.
    const blocks = -Math.cos(towards) * Math.sin(EVENING) + Math.sin(towards) * Math.cos(EVENING) > 0.8;
    return fits * (0.3 + 0.7 * round ** 2) * (blocks && round < 0.8 ? 0.3 : 1);
  });
  near.forEach((place, i) => {
    const room = (place.clear - FROM_ROAD) / WANDER;
    const dice = (salt: number) => hash2(i, seed, 900 + salt);
    const long = clamp(room, 130, 620) * mix(0.82, 1, dice(0));
    // The one in the best place is a single great rock.
    if (i === 0 || dice(1) < 0.4) domes.push(single(place, long, dice, seed + i * 31));
    else domes.push(...cluster(place, long, seed + i * 31));
  });
  const far = choose(road, seed + 1, 1500, 7600, 3600, 14, (clear) => (clear < 4600 || clear > 7400 ? 0 : 1));
  far.forEach((place, i) => {
    const dice = (salt: number) => hash2(i, seed, 920 + salt);
    domes.push({
      x: place.x, z: place.z, range: true, seed: seed + 500 + i,
      long: mix(900, 2300, dice(0)), wide: mix(260, 480, dice(1)),
      // Its long side is what is seen of it.
      turn: place.towards + Math.PI / 2 + (dice(2) - 0.5) * 0.9,
      tall: mix(90, 190, dice(3)),
    });
  });
  return domes;
}

/** The best places on a grid, well apart. */
function choose(
  road: readonly { x: number; z: number }[],
  seed: number,
  cell: number,
  beyond: number,
  apart: number,
  most: number,
  rate: (clear: number, x: number, z: number, towards: number) => number,
): Place[] {
  let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of road) {
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    z0 = Math.min(z0, p.z);
    z1 = Math.max(z1, p.z);
  }
  const wide = Math.max(cell, Math.max(x1 - x0, z1 - z0) / 90);
  const places: Place[] = [];
  for (let z = z0 - beyond; z <= z1 + beyond; z += wide) {
    for (let x = x0 - beyond; x <= x1 + beyond; x += wide) {
      let clear = Infinity;
      let towards = 0;
      for (const p of road) {
        const d = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (d >= clear) continue;
        clear = d;
        towards = Math.atan2(p.z - z, p.x - x);
      }
      clear = Math.sqrt(clear);
      const score = rate(clear, x, z, towards) * (0.8 + 0.2 * hash2(Math.round(x), Math.round(z), seed));
      if (score > 0.12) places.push({ x, z, clear, towards, score });
    }
  }
  places.sort((a, b) => b.score - a.score);
  const chosen: Place[] = [];
  for (const place of places) {
    if (chosen.length >= most) break;
    if (chosen.every((c) => Math.hypot(c.x - place.x, c.z - place.z) > apart)) chosen.push(place);
  }
  return chosen;
}

/** Share of the directions in which there is road, not too far away. */
function around(road: readonly { x: number; z: number }[], x: number, z: number): number {
  const seen = new Uint8Array(12);
  for (const p of road) {
    const [dx, dz] = [p.x - x, p.z - z];
    if (dx * dx + dz * dz > 2600 ** 2) continue;
    seen[Math.floor((Math.atan2(dz, dx) / (2 * Math.PI) + 1) * 12) % 12] = 1;
  }
  return seen.reduce((a, b) => a + b, 0) / 12;
}

function single({ x, z }: Place, long: number, dice: (salt: number) => number, seed: number): Dome {
  const wide = long * mix(0.72, 0.95, dice(2));
  return { x, z, long, wide, turn: dice(3) * Math.PI, tall: 60 + long * mix(0.42, 0.5, dice(4)), seed, range: false };
}

/** Domes that were one rock once, with clefts between them, lower towards the edge. */
function cluster({ x, z }: Place, reach: number, seed: number): Dome[] {
  const random = randomStream(seed);
  const domes: Dome[] = [];
  const count = 4 + Math.floor(random() * 5);
  for (let i = 0; i < count; i++) {
    const out = i === 0 ? 0.12 : 0.42 + 0.24 * random();
    const a = i * 2.39996 + random() * 0.8;
    const long = reach * (i === 0 ? 0.46 : mix(0.22, 0.36, random()));
    domes.push({
      x: x + Math.cos(a) * out * reach,
      z: z + Math.sin(a) * out * reach,
      long, wide: long * mix(0.7, 1, random()),
      turn: random() * Math.PI,
      tall: 24 + long * mix(0.72, 1.05, random()),
      seed: seed + i + 1,
      range: false,
    });
  }
  return domes;
}

/** How far the outline reaches in a direction, relative to an ellipse. `c`, `s`: cosine and sine from its length. */
export function outline({ seed, range }: Dome, c: number, s: number): number {
  const slow = noise2(c * 1.35 + seed * 0.37, s * 1.35 - seed * 0.11);
  const quick = noise2(c * 3.3 - seed * 0.23, s * 3.3 + seed * 0.19);
  const ragged = range ? 0.09 * noise2(c * 11 + seed, s * 11) : 0;
  return 1 + clamp(0.17 * slow + 0.07 * quick + ragged, 1 - WANDER, WANDER - 1);
}

const CELL = 256;

/** Finds the rock near a place quickly. */
export class Surroundings {
  private readonly cells = new Map<number, Dome[]>();

  constructor(
    domes: readonly Dome[],
    /** Further from the foot of the rock than this, nothing is found. */
    private readonly reach: number,
  ) {
    for (const dome of domes) {
      const out = Math.max(dome.long, dome.wide) * WANDER + reach;
      for (let i = Math.floor((dome.x - out) / CELL); i <= Math.floor((dome.x + out) / CELL); i++) {
        for (let j = Math.floor((dome.z - out) / CELL); j <= Math.floor((dome.z + out) / CELL); j++) {
          const key = i * 65536 + j;
          const cell = this.cells.get(key);
          if (cell) cell.push(dome);
          else this.cells.set(key, [dome]);
        }
      }
    }
  }

  /** Metres inside the foot of the nearest rock, about, negative outside; -Infinity if none is near. */
  inside(x: number, z: number): number {
    let most = -Infinity;
    for (const dome of this.cells.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL)) ?? []) {
      most = Math.max(most, insideOf(dome, x, z));
    }
    return most < -this.reach ? -Infinity : most;
  }
}

export function insideOf(dome: Dome, x: number, z: number): number {
  const [c, s] = [Math.cos(dome.turn), Math.sin(dome.turn)];
  const u = ((x - dome.x) * c + (z - dome.z) * s) / dome.long;
  const v = ((z - dome.z) * c - (x - dome.x) * s) / dome.wide;
  const r = Math.hypot(u, v);
  if (r < 1e-6) return dome.wide;
  const edge = outline(dome, u / r, v / r);
  // Metres along the way to the middle.
  return (edge / r - 1) * Math.hypot(x - dome.x, z - dome.z);
}
