import type { Route } from '../../../route/route';
import type { Ground } from '../../ground';
import { clamp, fbm, mix, noise2, smoothstep } from '../../noise';
import type { Land } from '../biome';
import { boundsOf } from './rocks';
import { createShore, DEEPEST, remembered, type Shore } from './shore';

export interface CoastLand extends Land {
  route: Route;
  shore: Shore;
  /** x and z around the route with its shore. */
  bounds: [number, number, number, number];
  /** How much of a place is bare white sand, 0 to 1. */
  sand(x: number, z: number): number;
  /** How much of a place is bare granite, 0 to 1. */
  slab(x: number, z: number, y: number, flatness: number): number;
}

/** Depth of the sea so far from a beach, and from a shore of rock. */
export const offBeach = (out: number) => DEEPEST * (1 - Math.exp(-((out / 780) ** 1.25)));
export const offRock = (out: number) => DEEPEST * (1 - Math.exp(-((out / 210) ** 0.85)));

/** Width of the dry sand between the water and the dunes. */
const beachWidth = remembered((x, z) => 33 + 13 * noise2(x / 260 + 5, z / 260));

export function coastLand(route: Route, lowest: number): CoastLand {
  const shore = createShore(route, lowest);
  const { level } = shore;

  /** Above the sea, or below it. `base` is the general height of the road there. */
  function height(x: number, z: number, base: number, away: number): number {
    const c = shore.inland(x, z);
    const rocky = shore.rocky(x, z);
    if (c <= 0) {
      const open = mix(offBeach(-c), offRock(-c), rocky);
      // Islets stand on a shelf.
      const deep = Math.min(open, mix(DEEPEST, 3.2, smoothstep(-75, -5, shore.islet(x, z))));
      // Ribs of rock and drifts of sand; never enough to come out of the water.
      const uneven = (1.6 * fbm(x / 70, z / 70, 2) + rocky * 1.8 * fbm(x / 22, z / 22, 2)) * Math.min(deep / 5, 1);
      return level - Math.max(deep + uneven, deep * 0.5);
    }
    const own = shore.island(x, z);
    const landward = shore.landward(x, z);
    const beach = beachWidth(x, z);
    // The first metres: a beach that rises to the dunes, or a step of rock.
    const sandy = 0.062 * Math.min(c, beach) + 2.6 * smoothstep(beach * 0.8, beach * 1.5, c);
    const stony = Math.min(5.5, 0.62 * c) + 1.4 * fbm(x / 26, z / 26, 2) * smoothstep(3, 16, c);
    const foot = mix(sandy, stony, rocky);
    if (own === c) {
      const { x: ix, z: iz, tall } = nearestIsland(x, z);
      const up = c / (c + Math.hypot(x - ix, z - iz));
      return level + foot + tall * smoothstep(0, 0.8, up) * (1 + 0.3 * noise2(ix + x / 160, iz + z / 160)) + 2 * fbm(x / 60, z / 60, 2) * up;
    }
    const strip = Math.max(c - landward, 20);
    const start = mix(beach, 6, rocky);
    // How far up from the shore to the road.
    const t = smoothish(clamp((c - start) / Math.max(strip - start, 10), 0, 1), rocky);
    const top = Math.max(base - level, foot);
    let y = mix(foot, top, t);
    // Dunes, highest behind the beach, and lumps under the heath.
    const dune = Math.abs(noise2(x / 58 + 0.2 * noise2(x / 23, z / 23), z / 58 + 4));
    const free = smoothstep(10, 60, away);
    y += (1 - rocky) * 3.4 * (1 - dune) * smoothstep(beach * 0.9, beach * 1.7, c) * mix(0.35, 1, free) * (1 - 0.6 * t);
    y += 1.7 * fbm(x / 41 + 9, z / 41, 2) * free * smoothstep(12, 40, c);
    if (landward > 0) {
      // Behind the road the land goes on rising, here more and there less, to low hills.
      const steep = 0.13 + 0.16 * noise2(x / 700 + 30, z / 700);
      y += steep * 210 * (1 - Math.exp(-landward / 210)) * smoothstep(0, 60, landward);
      y += (15 + 34 * fbm(x / 640 + 2, z / 640 - 7, 3)) * smoothstep(120, 800, landward);
    }
    return level + y;
  }

  function nearestIsland(x: number, z: number) {
    let best = shore.islands[0]!;
    let nearest = Infinity;
    for (const island of shore.islands) {
      const d = Math.hypot(island.x - x, island.z - z) / island.long;
      if (d < nearest) [nearest, best] = [d, island];
    }
    return best;
  }

  const sand = remembered((x, z) => {
    const c = shore.inland(x, z);
    if (c > 900) return 0;
    const rocky = shore.rocky(x, z);
    const beach = beachWidth(x, z);
    const open = (1 - smoothstep(0.35, 0.65, rocky)) * smoothstep(beach * 1.5, beach * 1.02, c + 7 * noise2(x / 17, z / 17));
    // The wind has laid the dunes bare here and there, most of all near the beach.
    const [u, v] = [x + 24 * noise2(x / 40, z / 40 + 7), z + 24 * noise2(x / 40 + 9, z / 40)];
    const blown = 1.7 * fbm(u / 92 + 60, v / 60, 4);
    const out = smoothstep(0.5, 0.74, blown + 0.42 * smoothstep(210, 40, c) * (1 - 0.5 * rocky) - 0.45 * smoothstep(120, 700, c));
    return Math.max(open, 0.95 * out);
  });

  /** How much granite there is but for steep places, on land and under water. */
  const dryRock = remembered((x, z) => {
    const c = shore.inland(x, z);
    if (c < -60 || c > 500) return 0;
    const rocky = shore.rocky(x, z);
    if (rocky === 0) return 0;
    const edge = rocky * smoothstep(38, 14, c + 16 * fbm(x / 30, z / 30, 2));
    const bare = rocky * smoothstep(0.12, 0.36, 1.7 * fbm(x / 61 + 11 + 0.3 * noise2(x / 25, z / 25), z / 61, 4) + 0.55 * smoothstep(130, 25, c) - 0.35);
    return Math.max(edge, bare);
  });

  function slab(x: number, z: number, y: number, flatness: number): number {
    const c = shore.inland(x, z);
    if (y < level && c < 0) {
      const beside = smoothstep(-20, -3, shore.islet(x, z));
      if (beside > 0 || c < -60) return beside;
    }
    if (c < -60 || c > 500) return 0;
    const rocky = shore.rocky(x, z);
    const steep = smoothstep(0.86, 0.76, flatness) * rocky;
    return y < level ? rocky * smoothstep(-55, -4, c) : Math.max(dryRock(x, z), steep);
  }

  const road = Array.from({ length: 200 }, (_, i) => route.sample((i / 199) * route.length)).map((s) => ({ x: s.east, z: -s.north }));
  return {
    route,
    shore,
    bounds: boundsOf(road, 1300),
    sand,
    slab,
    treeline: Infinity,
    height,
    cut: 0.55,
    ease: [0.55, 0.12],
    detail: {},
    detailed(x, z, size) {
      // The line between land and water has to be drawn finer than the land beside it.
      const c = Math.abs(shore.inland(x + size / 2, z + size / 2));
      if (c > size * 1.1 + 40) return false;
      const landward = -shore.landward(x + size / 2, z + size / 2);
      return size > (landward < 420 ? 128 : landward < 900 ? 256 : landward < 2200 ? 512 : 1024);
    },
    /** Heath, dense where it isn't blown away. */
    wood(x, z, y) {
      if (y < level + 1.2) return 0;
      const c = shore.inland(x, z);
      const salt = smoothstep(4, 32, c);
      return clamp(0.92 + 0.5 * fbm(x / 130, z / 130, 2), 0, 1) * salt * (1 - sand(x, z)) * (1 - slab(x, z, y, 1));
    },
    farm: (x, z) => sand(x, z),
    scree(x, z, y) {
      return slab(x, z, y, 1);
    },
  };
}

/** Land that is neither rock nor beach, and far enough from the boulders on the shore. */
export function firm(ground: Ground, x: number, y: number, z: number): boolean {
  const { shore, slab } = ground.land as CoastLand;
  const c = shore.inland(x, z);
  if (y < shore.level + 2.2 || c < 30) return false;
  return shore.rocky(x, z) < (c < 90 ? 0.08 : 0.5) && slab(x, z, y, 1) < 0.2;
}

/** Hillsides are hollow at the foot and rounded at the top; rock rises at once. */
const smoothish = (t: number, rocky: number) => mix(t * t * (3 - 2 * t) * 0.6 + t * 0.4, t ** 0.8, rocky);
