import type { Route } from '../../../route/route';
import { clamp, fbm, mix, noise2, smoothstep } from '../../noise';
import type { Land } from '../biome';
import { placeFormations, Surroundings, type Dome } from './formations';

/** So far from the rock, water that runs off it still feeds scrub. */
const FOOT = 170;

export interface OutbackLand extends Land {
  domes: readonly Dome[];
  /** Metres inside the foot of the nearest rock, negative outside, -Infinity far from any. */
  rock(x: number, z: number): number;
}

/** A plain as flat as the route lets it be, with dry creeks. */
export function outbackLand(route: Route): OutbackLand {
  const domes = placeFormations(route);
  const surroundings = new Surroundings(domes, FOOT);
  const rock = (x: number, z: number) => surroundings.inside(x, z);
  return {
    domes,
    rock,
    treeline: Infinity,
    cut: 0.5,
    ease: [0.7, 0.7],
    detail: {},
    height(x, z, base, away) {
      const free = away / (away + 260);
      const swells = 9 * fbm(x / 1100, z / 1100 + 5, 2) * free + 1.5 * fbm(x / 140 + 7, z / 140, 2) * (0.25 + 0.75 * free);
      // Sand and stones have gathered at the foot of the rock.
      const apron = 6 * smoothstep(-FOOT, 10, rock(x, z)) ** 2;
      return base + swells + apron - 1.6 * creek(x, z) * free;
    },
    wood(x, z, _y, _flatness, away) {
      const inside = rock(x, z);
      if (inside > 0) return 0;
      const fed = 0.55 * smoothstep(-FOOT, -18, inside) * smoothstep(-0.25, 0.3, noise2(x / 70, z / 70 + 9));
      // Now and then a belt of trees crosses the plain, away from the road and any water.
      const belt = 0.4 * smoothstep(0.42, 0.62, noise2(x / 1500 + 40, z / 620)) * smoothstep(250, 700, away);
      return Math.max(0.8 * creek(x, z), fed, belt);
    },
    farm: () => 0,
    scree: (x, z) => 1 - grassy(x, z),
  };
}

/** How much of a place is a dry creek, 0 to 1: a winding belt some fifty metres wide. */
export function creek(x: number, z: number): number {
  const line = noise2(x / 2700 + 9.3, z / 2700) + 0.13 * noise2(x / 430, z / 430 + 3) + 0.03 * noise2(x / 90, z / 90);
  return smoothstep(0.055, 0.012, Math.abs(line));
}

/** How much of the earth dry grass covers, 0 to 1. It grows in patches, with bare ground between them. */
export function grassy(x: number, z: number): number {
  const region = noise2(x / 900 + 4, z / 900);
  const patch = fbm(x / 46, z / 46 + 11, 3) + 0.35 * noise2(x / 9, z / 9);
  return clamp(mix(0.02, 1, smoothstep(-0.02, 0.5, patch + 0.3 * region)) + 0.35 * creek(x, z), 0, 1);
}
