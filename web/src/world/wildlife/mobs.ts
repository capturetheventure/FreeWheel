import { emptySample, type Route } from '../../route/route';
import type { Wildlife } from '../biomes/biome';
import { CLEAR } from '../dimensions';
import { REACH, type Ground } from '../ground';
import { clamp, hash2, mix } from '../noise';
import type { Obstacles } from '../plants/placement';

/**
 * Where kangaroos stand beside a road and which way each of them gets away, worked
 * out once per route and the same every time. Only plain numbers. Every metre of
 * every way out is checked here, so that nobody has to look where they hop.
 */

/** One animal's place in its mob. */
export interface Roo {
  x: number;
  z: number;
  /** Which way it faces there, radians clockwise from north. */
  heading: number;
  /** Metres to the road. */
  away: number;
  /** Relative to a large male. */
  size: number;
  /** 0 to 1, for telling them apart by colour and temper. */
  tone: number;
  /** Its way out, x and z in turn, a point for every `TRACK_STEP` metres. Begins where it stands. */
  track: Float32Array;
}

/** A strip of ground, or a circle, that nothing tall grows on. */
export interface Strip {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  radius: number;
}

export interface Mob {
  /** Metres along the route of the place on the road they are next to. */
  at: number;
  x: number;
  z: number;
  roos: Roo[];
  /** Where they feed, how they are seen from the road, and their ways out. */
  strips: Strip[];
}

export const TRACK_STEP = 1;
/** How long a way out has to be at least, and is at best, metres. */
const SHORTEST = 48;
const LONGEST = 92;
/** So far from the road they feel safe, metres. */
const SAFE = 42;
/** Metres along the route between two mobs. */
const APART = [1000, 2000] as const;
/** The same as the crow flies: roads come back to where they were. */
const APART_ANYWHERE = 450;
/** Nobody sets off in the middle of a mob. */
const FIRST = 320;
/** How far on from where a mob is due a place for it is looked for, metres, and in which steps. */
const SEARCH = 560;
const SEARCH_STEP = 35;
/** Room each has to itself, metres. */
const ELBOW = 2.4;
/** Half the width of a hopping kangaroo with some air on either side. */
const HALF_WIDTH = 0.7;
/** Steepest way they take, rise over run. */
const STEEPEST = 0.42;
/** From so far before and after they are seen past the bushes along the road, metres. */
export const SEEN_FROM = [-75, -60, -45, -32, -20, -8, 5] as const;
/** Ways out, turned forward from straight away from the road: whoever rides on sees most of a flight that goes ahead. */
const WAYS = [0.8, 0.6, 1, 0.35, 0, -0.35, -0.7] as const;
/** No animal comes closer to the middle of any road. */
export const KEEP_OFF = CLEAR.fence + 1.5;

/** Can be interrupted: takes a few milliseconds for each mob. */
export function* planMobs(route: Route, ground: Ground, obstacles: Obstacles): Generator<void, Mob[]> {
  const { wildlife } = ground.biome;
  const mobs: Mob[] = [];
  if (!wildlife) return mobs;
  // No two routes alike, but each the same on every ride.
  const seed = Math.round(route.length) * 64;
  let due = FIRST + 500 * hash2(seed, 1, 710);
  for (let i = seed + 1; due < route.length - 120; i++) {
    let next = due + mix(...APART, hash2(i, 2, 710));
    for (let on = 0; on < SEARCH; on += SEARCH_STEP) {
      yield;
      const at = due + on;
      if (at > route.length - 120) break;
      if (route.before(at)) continue;
      const mob = yield* gather(route, ground, obstacles, wildlife, at, i, mobs);
      if (!mob) continue;
      mobs.push(mob);
      next = Math.max(next, at + APART[0]);
      break;
    }
    due = next;
  }
  return mobs;
}

const sample = emptySample();

/** A mob beside this place on the road, if there is room for one. */
function* gather(
  route: Route, ground: Ground, obstacles: Obstacles, wildlife: Wildlife, at: number, number: number, others: readonly Mob[],
): Generator<void, Mob | null> {
  const dice = (salt: number) => hash2(number, salt, 711);
  const { heading, east, north } = route.sample(at, sample);
  const first = dice(0) < 0.5 ? -1 : 1;
  const across = mix(...wildlife.across, dice(1));
  const count = 2 + Math.floor(dice(2) ** 1.2 * 5);
  for (const side of [first, -first]) {
    const x = east + Math.cos(heading) * side * across;
    const z = -north + Math.sin(heading) * side * across;
    if (others.some((o) => Math.hypot(o.x - x, o.z - z) < APART_ANYWHERE)) continue;
    // Beside another stretch of road just as well.
    if (ground.roadDistance(x, z) < across - 1 || !firm(ground, obstacles, wildlife, x, z)) continue;
    const out = heading + (side * Math.PI) / 2;
    const homes = places(ground, obstacles, wildlife, x, z, heading, count, dice);
    if (homes.length < 2) continue;
    for (const forward of WAYS) {
      yield;
      const turn = -side * forward;
      const bend = (dice(3) - 0.5) * 0.9;
      const lead = way(x, z, out + turn, bend, LONGEST);
      const length = open(ground, obstacles, wildlife, lead);
      if (length < SHORTEST) continue;
      const roos: Roo[] = [];
      for (const [k, home] of homes.entries()) {
        const track = trackOf(home, x, z, out + turn, bend, length - 2 - 2.6 * ((k * 2) % count), wildlife.spread, (k + 0.5) / homes.length - 0.5);
        const free = open(ground, obstacles, wildlife, track);
        const last = Math.floor(free / TRACK_STEP) * 2;
        if (free < SHORTEST - 16 || ground.roadDistance(track[last]!, track[last + 1]!) < SAFE) continue;
        const own = (salt: number) => hash2(number, k, 712 + salt);
        // Side on to the road more often than not, and never with the back to where they will go.
        const aside = (own(0) < 0.5 ? -1 : 1) * mix(0.7, 1.9, own(1));
        roos.push({
          x: track[0]!, z: track[1]!, away: ground.roadDistance(track[0]!, track[1]!), heading: headingAlong(track) + aside, size: k === 0 ? mix(0.92, 1.04, own(2)) : mix(0.66, 0.9, own(2)), tone: own(3),
          track: track.slice(0, last + 2),
        });
      }
      if (roos.length < 2) continue;
      return { at, x, z, roos, strips: stripsOf(route, at, x, z, roos) };
    }
  }
  return null;
}

/** Whether a kangaroo can stand there. */
function firm(ground: Ground, obstacles: Obstacles, wildlife: Wildlife, x: number, z: number): boolean {
  return !obstacles.blocked(x, z, HALF_WIDTH) && wildlife.firm(ground, x, ground.height(x, z), z);
}

/** Places around the middle of a mob, each with room to itself. Longer along the road than across it. */
function places(
  ground: Ground, obstacles: Obstacles, wildlife: Wildlife, x: number, z: number, heading: number, count: number, dice: (salt: number) => number,
): { x: number; z: number }[] {
  const homes: { x: number; z: number }[] = [];
  const least = Math.min(...wildlife.across) - 2;
  for (let k = 0; homes.length < count && k < count * 5; k++) {
    const along = (dice(20 + k * 2) - 0.5) * (6 + 2.6 * count);
    const over = (dice(21 + k * 2) - 0.5) * 8;
    const home = {
      x: x + Math.sin(heading) * along + Math.cos(heading) * over,
      z: z - Math.cos(heading) * along + Math.sin(heading) * over,
    };
    if (homes.some((h) => Math.hypot(h.x - home.x, h.z - home.z) < ELBOW)) continue;
    if (ground.roadDistance(home.x, home.z) < Math.max(least, KEEP_OFF)) continue;
    if (firm(ground, obstacles, wildlife, home.x, home.z)) homes.push(home);
  }
  return homes;
}

/** A line that sets out in one direction and slowly turns by `bend` in all. */
function way(x: number, z: number, heading: number, bend: number, length: number): Float32Array {
  const points = Math.floor(length / TRACK_STEP) + 1;
  const line = new Float32Array(points * 2);
  for (let i = 0; i < points; i++) {
    line[i * 2] = x;
    line[i * 2 + 1] = z;
    const h = heading + (bend * i) / points;
    x += Math.sin(h) * TRACK_STEP;
    z -= Math.cos(h) * TRACK_STEP;
  }
  return line;
}

/** One animal's own way: from where it stands beside the others', `lane` from -0.5 to 0.5. */
function trackOf(
  home: { x: number; z: number }, x: number, z: number, heading: number, bend: number, length: number, spread: number, lane: number,
): Float32Array {
  const lead = way(x, z, heading, bend, length + 6);
  const [ox, oz] = [home.x - x, home.z - z];
  // How far ahead of the middle of the mob it stands already, and how far to the side.
  const ahead = ox * Math.sin(heading) - oz * Math.cos(heading);
  const aside = ox * Math.cos(heading) + oz * Math.sin(heading);
  const raw: number[] = [];
  for (let d = 0; d <= length; d += TRACK_STEP) {
    const on = clamp(ahead + d, -6, length + 5);
    const t = Math.min(d / 26, 1);
    const off = mix(aside, lane * spread * (0.6 + (0.4 * d) / length), t * t * (3 - 2 * t));
    const i = clamp(Math.floor(on / TRACK_STEP), 0, lead.length / 2 - 2);
    const h = heading + (bend * i) / (LONGEST / TRACK_STEP);
    const f = on / TRACK_STEP - i;
    raw.push(
      mix(lead[i * 2]!, lead[i * 2 + 2]!, f) + Math.cos(h) * off,
      mix(lead[i * 2 + 1]!, lead[i * 2 + 3]!, f) + Math.sin(h) * off,
    );
  }
  return evenly(raw);
}

/** The same line with its points `TRACK_STEP` apart. */
function evenly(line: readonly number[]): Float32Array {
  const out = [line[0]!, line[1]!];
  let left = TRACK_STEP;
  for (let i = 2; i < line.length; i += 2) {
    let [ax, az] = [line[i - 2]!, line[i - 1]!];
    const [bx, bz] = [line[i]!, line[i + 1]!];
    for (let d = Math.hypot(bx - ax, bz - az); d >= left; d = Math.hypot(bx - ax, bz - az)) {
      ax += ((bx - ax) * left) / d;
      az += ((bz - az) * left) / d;
      out.push(ax, az);
      left = TRACK_STEP;
    }
    left -= Math.hypot(bx - ax, bz - az);
  }
  return Float32Array.from(out);
}

const headingAlong = (track: Float32Array) => Math.atan2(track[8]! - track[0]!, -(track[9]! - track[1]!));

/**
 * How far along a line a kangaroo gets: firm ground, not too steep, nothing in the
 * way, and never closer to any road than a moment ago.
 */
function open(ground: Ground, obstacles: Obstacles, wildlife: Wildlife, line: Float32Array): number {
  let road = 0;
  let before = 0;
  for (let i = 0; i < line.length; i += 2) {
    const [x, z] = [line[i]!, line[i + 1]!];
    const away = ground.roadDistance(x, z);
    const y = ground.height(x, z);
    const ok =
      away >= Math.min(road, REACH - 1) - 0.02 && away > KEEP_OFF && !obstacles.blocked(x, z, HALF_WIDTH) &&
      (i === 0 || Math.abs(y - before) < STEEPEST * TRACK_STEP) && wildlife.firm(ground, x, y, z);
    if (!ok) return Math.max(i / 2 - 3, 0) * TRACK_STEP;
    road = Math.max(road, away);
    before = y;
  }
  return (line.length / 2 - 1) * TRACK_STEP;
}

/** What has to stay free of trees and bushes for all that. */
function stripsOf(route: Route, at: number, x: number, z: number, roos: readonly Roo[]): Strip[] {
  const strips: Strip[] = SEEN_FROM.map((along) => {
    const { east, north } = route.sample(clamp(at + along, 0, route.length), sample);
    return { ax: east, az: -north, bx: x, bz: z, radius: 1.3 };
  });
  for (const { x: ax, z: az, track } of roos) {
    strips.push({ ax, az, bx: ax, bz: az, radius: 2.2 });
    for (let i = 0; i + 2 < track.length; i += 16) {
      const j = Math.min(i + 16, track.length - 2);
      strips.push({ ax: track[i]!, az: track[i + 1]!, bx: track[j]!, bz: track[j + 1]!, radius: HALF_WIDTH + 0.4 });
    }
  }
  return strips;
}

/** Side of the squares that strips are looked up by. */
const SQUARE = 32;
/** Plants reach this far at most. */
export const WIDEST = 7;

/** Whether something that reaches so far around it would stand in the way of a mob or a herd. */
export function createPads(mobs: readonly { strips: readonly Strip[] }[]): (x: number, z: number, reach: number) => boolean {
  const squares = new Map<string, Strip[]>();
  for (const strip of mobs.flatMap((mob) => mob.strips)) {
    const { ax, az, bx, bz, radius } = strip;
    const out = radius + WIDEST;
    for (let i = Math.floor((Math.min(ax, bx) - out) / SQUARE); i * SQUARE <= Math.max(ax, bx) + out; i++) {
      for (let j = Math.floor((Math.min(az, bz) - out) / SQUARE); j * SQUARE <= Math.max(az, bz) + out; j++) {
        const id = `${i},${j}`;
        const there = squares.get(id);
        if (there) there.push(strip);
        else squares.set(id, [strip]);
      }
    }
  }
  return (x, z, reach) =>
    squares.get(`${Math.floor(x / SQUARE)},${Math.floor(z / SQUARE)}`)?.some((strip) => fromStrip(strip, x, z) < strip.radius + Math.min(reach, WIDEST)) ?? false;
}

function fromStrip({ ax, az, bx, bz }: Strip, x: number, z: number): number {
  const [dx, dz] = [bx - ax, bz - az];
  const length2 = dx * dx + dz * dz;
  const t = length2 === 0 ? 0 : clamp(((x - ax) * dx + (z - az) * dz) / length2, 0, 1);
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}
