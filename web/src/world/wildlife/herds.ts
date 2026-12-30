import { emptySample, type Route } from '../../route/route';
import type { Livestock } from '../biomes/biome';
import { CLEAR } from '../dimensions';
import type { Ground } from '../ground';
import { hash2, mix } from '../noise';
import type { Obstacles } from '../plants/placement';
import type { RoadsidePlan } from '../roadside/plan';
import { BEASTS } from './beasts';
import { KEEP_OFF, SEEN_FROM, type Mob, type Strip } from './mobs';

/** Where cows, sheep and emus stand beside a road, worked out once per route. Only plain numbers. */

export interface Animal {
  x: number;
  z: number;
  heading: number;
  size: number;
  /** 0 to 1, for telling them apart by colour and temper. */
  tone: number;
}

export interface GrazingHerd {
  /** Metres along the route. */
  at: number;
  x: number;
  z: number;
  kind: Livestock['beast'];
  animals: Animal[];
  /** Where they stand and how they are seen from the road: nothing tall grows there. */
  strips: Strip[];
}

/** How far on from where a herd is due a place for it is looked for, metres, and in which steps. */
const SEARCH = 640;
const SEARCH_STEP = 40;
/** Metres between any two groups of animals, as the crow flies. */
const APART = 260;
/** So far below the road at most: further down only their backs would be seen, metres. */
const LOWEST = 1.6;
/** Steepest ground they stand on, rise over run. */
const STEEPEST = 0.34;

const sample = emptySample();

/** Can be interrupted. Most places are ruled out at once. */
export function* planHerds(route: Route, ground: Ground, obstacles: Obstacles, plan: RoadsidePlan, mobs: readonly Mob[] = []): Generator<void, GrazingHerd[]> {
  const herds: GrazingHerd[] = [];
  const { livestock = [] } = ground.biome;
  if (livestock.length === 0) return herds;
  // No two routes alike, but each the same on every ride.
  const seed = Math.round(route.length) * 64;
  const every = livestock[0]!.every;
  let due = 180 + 400 * hash2(seed, 1, 730);
  for (let i = seed + 1; due < route.length - 100; i++) {
    const kept = livestock[Math.floor(hash2(i, 1, 731) * livestock.length)]!;
    let next = due + mix(...every, hash2(i, 2, 731));
    for (let on = 0; on < SEARCH; on += SEARCH_STEP) {
      yield;
      const at = due + on;
      if (at > route.length - 100) break;
      if (route.before(at)) continue;
      const herd = gather(route, ground, obstacles, plan, kept, at, i, [...herds, ...mobs]);
      if (!herd) continue;
      herds.push(herd);
      next = Math.max(next, at + every[0]);
      break;
    }
    due = next;
  }
  return herds;
}

function gather(
  route: Route, ground: Ground, obstacles: Obstacles, plan: RoadsidePlan, kept: Livestock, at: number, number: number,
  others: readonly { x: number; z: number }[],
): GrazingHerd | null {
  const dice = (salt: number) => hash2(number, salt, 732);
  const { elbow } = BEASTS[kept.beast];
  const { heading, east, north, elevation } = route.sample(at, sample);
  const [sin, cos] = [Math.sin(heading), Math.cos(heading)];
  const first = dice(0) < 0.5 ? -1 : 1;
  const count = Math.round(mix(...kept.count, dice(1)));
  const deep = 2 + elbow * Math.sqrt(count) * 0.8;
  const across = Math.max(kept.nearest + deep, CLEAR.fence + 2 + deep) + 5 * dice(2);
  const wide = 4 + elbow * Math.sqrt(count) * 1.5;
  for (const side of [first, -first]) {
    const x = east + cos * side * across;
    const z = -north + sin * side * across;
    if (others.some((o) => Math.hypot(o.x - x, o.z - z) < APART)) continue;
    if (ground.roadDistance(x, z) < across - 1.5 || !stands(ground, obstacles, kept, x, z)) continue;
    if (ground.height(x, z) < elevation - LOWEST) continue;
    // Somebody has put up a fence for them.
    const fence = [...plan.fences, ...plan.walls].find((f) => f.side === side && at > f.from + 9 && at < f.to - 9);
    if (kept.fenced && !fence) continue;
    const animals: Animal[] = [];
    // They look much the same way, as grazing herds do.
    const facing = dice(3) * Math.PI * 2;
    for (let k = 0; animals.length < count && k < count * 5; k++) {
      const own = (salt: number) => hash2(number, k, 733 + salt);
      const along = (own(0) - 0.5) * 2 * wide;
      const over = (own(1) - 0.5) * 2 * deep;
      if (fence && (at + along < fence.from + 2 || at + along > fence.to - 2)) continue;
      const [px, pz] = [x + sin * along + cos * over, z - cos * along + sin * over];
      if (animals.some((a) => Math.hypot(a.x - px, a.z - pz) < elbow)) continue;
      if (ground.roadDistance(px, pz) < Math.max(kept.nearest, KEEP_OFF + elbow / 3) || !stands(ground, obstacles, kept, px, pz)) continue;
      // Now and then a young one.
      const young = kept.beast !== 'emu' && own(2) < 0.16;
      animals.push({
        x: px, z: pz, heading: facing + (own(3) - 0.5) * 2.2, size: young ? mix(0.55, 0.68, own(4)) : mix(0.92, 1.06, own(4)), tone: own(5),
      });
    }
    if (animals.length < Math.min(3, count)) continue;
    const strips: Strip[] = animals.map((a) => ({ ax: a.x, az: a.z, bx: a.x, bz: a.z, radius: elbow * 0.6 }));
    for (const on of SEEN_FROM) {
      const from = route.sample(Math.min(Math.max(at + on, 0), route.length), sample);
      strips.push({ ax: from.east, az: -from.north, bx: x, bz: z, radius: 1.5 });
    }
    return { at, x, z, kind: kept.beast, animals, strips };
  }
  return null;
}

/** Whether one can stand there: open, dry and fairly level, with nothing in the way. */
function stands(ground: Ground, obstacles: Obstacles, kept: Livestock, x: number, z: number): boolean {
  if (obstacles.blocked(x, z, 1.3)) return false;
  const y = ground.height(x, z);
  const [dx, dz] = [ground.height(x + 1.5, z) - ground.height(x - 1.5, z), ground.height(x, z + 1.5) - ground.height(x, z - 1.5)];
  const slope = Math.hypot(dx, dz) / 3;
  return slope < STEEPEST && kept.feeds(ground, x, y, z, 1 / Math.hypot(slope, 1));
}
