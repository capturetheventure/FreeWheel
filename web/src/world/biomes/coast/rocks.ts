import type { Ground } from '../../ground';
import { hash2, mix, noise2, randomStream } from '../../noise';
import { headlands, LIGHT_RADIUS } from './headlands';
import type { CoastLand } from './land';

/**
 * Where granite lies along the shore: whalebacks at the edge of the water, heaps
 * of rounded boulders that stand in the shallows, bare domes on the headlands, and
 * islets off the beaches. Plain numbers; `boulders.ts` gives them a surface.
 */
export interface Rock {
  x: number;
  z: number;
  /** Height of its middle; most of what is below stays hidden. */
  y: number;
  /** Half its length, width and height. */
  long: number;
  wide: number;
  tall: number;
  turn: number;
  /** How far it leans over. */
  tilt: number;
  seed: number;
  kind: 'boulder' | 'whaleback' | 'islet';
  /** Metres to the road: nobody ever sees it from closer. */
  far: number;
}

const CELL = 30;
/** No rock is as close to the road as the rider's camera may go: it knows of the ground, but not of these. */
const CAMERA = 14;
/** Rock further from the road than this is left to the ground's colour, metres. */
const REACH = 1500;
/** Rocks that look smaller than this from the road, size over distance, aren't worth their triangles. */
const SMALLEST = 0.006;
/** Places looked at before the work can be interrupted. */
const PER_PAUSE = 60;

export function* placeRocks(ground: Ground, land: CoastLand, box: readonly [number, number, number, number]): Generator<void, Rock[]> {
  const { shore } = land;
  const rocks: Rock[] = [];
  const lights = yield* headlands(ground);
  // Near the road to the centimetre, further off as the shore knows it.
  const fromRoad = (x: number, z: number) => Math.max(ground.roadDistance(x, z), Math.abs(shore.landward(x, z)) - 30);
  const add = (rock: Omit<Rock, 'y' | 'far'>, sunk: number) => {
    const bottom = ground.height(rock.x, rock.z);
    // One that would only just stay under water is as much larger as it takes to stand out of it.
    const wanted = (shore.level + 0.4 * rock.tall - bottom) / (rock.tall * (1 + sunk));
    const grow = wanted > 1 && wanted < 2.1 ? wanted : 1;
    const [long, wide, tall] = [rock.long * grow ** 0.7, rock.wide * grow ** 0.7, rock.tall * grow];
    const far = fromRoad(rock.x, rock.z);
    if (far < Math.max(long, wide) * 1.2 + CAMERA || Math.max(long, tall) < far * SMALLEST) return;
    if (lights.some((light) => Math.hypot(light.x - rock.x, light.z - rock.z) < LIGHT_RADIUS + Math.max(long, wide) * 1.1)) return;
    rocks.push({ ...rock, far, long, wide, tall, y: bottom + tall * sunk });
  };
  const heap = (x: number, z: number, largest: number, count: number, seed: number) => {
    const random = randomStream(seed);
    // A few great ones, and smaller ones that rolled down between them.
    for (let i = 0; i < count; i++) {
      const size = largest * (i === 0 ? 1 : mix(0.22, 0.85, random() ** 1.5));
      const out = i === 0 ? 0 : largest * (0.75 + 0.42 * i ** 0.62) * (0.8 + 0.5 * random());
      const a = i * 2.39996 + random() * 0.9;
      add({
        x: x + Math.cos(a) * out, z: z + Math.sin(a) * out, long: size * mix(1, 1.35, random()), wide: size * mix(0.75, 1, random()),
        tall: size * mix(0.72, 1.08, random()), turn: random() * Math.PI, tilt: (random() - 0.5) * 0.7, seed: seed + i * 7, kind: 'boulder',
      }, mix(0.3, 0.62, random()));
    }
  };

  let looked = 0;
  const [x0, z0, x1, z1] = box;
  for (let j = Math.floor(z0 / CELL); j * CELL < z1; j++) {
    for (let i = Math.floor(x0 / CELL); i * CELL < x1; i++) {
      if (++looked % PER_PAUSE === 0) yield;
      const dice = (salt: number) => hash2(i, j, 600 + salt);
      const [x, z] = [(i + dice(0)) * CELL, (j + dice(1)) * CELL];
      if (Math.abs(shore.landward(x, z)) > REACH) continue;
      const c = shore.inland(x, z);
      if (c < -75 || c > 170) continue;
      const rocky = shore.rocky(x, z);
      const seed = (hash2(i, j, 611) * 1e6) | 0;
      // Whole stretches of shore are heaps of boulders, others smooth slabs.
      const heaped = noise2(x / 150 + 20, z / 150);
      if (rocky > 0.42 && c > -16 && c < 24) {
        if (dice(2) < 0.62 - 0.4 * heaped) {
          const long = mix(11, 34, dice(3) ** 1.4) * mix(0.75, 1.15, rocky);
          add({
            x, z, long, wide: long * mix(0.5, 0.85, dice(4)), tall: long * mix(0.2, 0.34, dice(5)) + 2, turn: dice(6) * Math.PI,
            tilt: (dice(7) - 0.5) * 0.24, seed, kind: 'whaleback',
          }, 0.12);
        }
        if (dice(8) < 0.42 + 0.5 * heaped) heap(x, z, mix(2.2, 6.5, dice(9) ** 1.3), 3 + Math.floor(dice(10) * 7), seed + 1);
      } else if (rocky > 0.3 && c > -46 && c <= -16) {
        if (dice(2) < 0.42 + 0.5 * heaped) heap(x, z, mix(2.6, 6, dice(3)), 2 + Math.floor(dice(4) * 7), seed);
      } else if (rocky > 0.12 && rocky <= 0.42 && c > -40 && c < 14) {
        // Where a beach ends there are always a few that came down from the headland.
        if (dice(2) < 0.7) heap(x, z, mix(1.8, 5.6, dice(3)), 2 + Math.floor(dice(4) * 9), seed);
      } else if (rocky > 0.6 && c >= 24 && land.slab(x, z, shore.level + 9, 1) > 0.5 && dice(2) < 0.5) {
        const long = mix(9, 26, dice(3));
        add({
          x, z, long, wide: long * mix(0.6, 0.95, dice(4)), tall: long * mix(0.13, 0.24, dice(5)) + 1, turn: dice(6) * Math.PI,
          tilt: (dice(7) - 0.5) * 0.2, seed, kind: 'whaleback',
        }, 0);
      } else if (rocky < 0.2 && c < -20 && dice(2) < 0.012) {
        heap(x, z, mix(1.6, 3.4, dice(3)), 1 + Math.floor(dice(4) * 3), seed);
      }
    }
  }
  for (const { x, z, long, wide, tall, turn, seed } of shore.islets) {
    const random = randomStream(seed);
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const count = 2 + Math.floor(random() * 3);
    // Backs in a row, one great and the others lower, joined below the water.
    for (let i = 0; i < count; i++) {
      const along = (i - (count - 1) / 2) * (long * 1.35) / count + (random() - 0.5) * 8;
      const share = i === 1 ? 1 : mix(0.5, 0.82, random());
      const across = (random() - 0.5) * wide * 0.4;
      rocks.push({
        x: x + c * along - s * across, z: z + s * along + c * across, y: shore.level - 3.5,
        long: (long / count) * mix(1.05, 1.35, random()) * mix(0.8, 1, share), wide: wide * share, tall: (tall + 3.5) * share,
        turn: turn + (random() - 0.5) * 0.5, tilt: 0, seed: seed + i * 13, kind: 'islet', far: fromRoad(x, z),
      });
      yield;
    }
    for (let k = 0; k < 5; k++) {
      const a = random() * Math.PI * 2;
      heap(x + Math.cos(a) * long * 0.95 * c - Math.sin(a) * wide * s, z + Math.cos(a) * long * 0.95 * s + Math.sin(a) * wide * c, mix(1.6, 4.2, random()), 3, seed + 100 + k);
    }
  }
  return rocks;
}

/** Bounds of a route with the shore around it. */
export function boundsOf(points: Iterable<{ x: number; z: number }>, margin: number): [number, number, number, number] {
  let [x0, z0, x1, z1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, z } of points) {
    x0 = Math.min(x0, x - margin);
    x1 = Math.max(x1, x + margin);
    z0 = Math.min(z0, z - margin);
    z1 = Math.max(z1, z + margin);
  }
  return [x0, z0, x1, z1];
}
