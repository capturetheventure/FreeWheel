import type { Ground } from '../../ground';
import { stagesOf } from '../../roadside/stages';
import type { CoastLand } from './land';

/** Where a lighthouse stands: along the route, and metres to the right of the road. */
export interface Headland {
  at: number;
  across: number;
  x: number;
  z: number;
  heading: number;
  /** Of its floor, at the uphill side. */
  y: number;
}

/** Metres of road between one light and the next. */
const EVERY = 18_000;
/** Ground it needs to itself, and how far that may fall: as much as its foundation can take. */
export const LIGHT_RADIUS = 11.5;
export const UNEVEN = 3.4;
/** Metres from the water: above the spray, before the heath begins. */
const INLAND = [24, 48] as const;
/** Further from the road it would be a detail on the horizon. */
const FURTHEST = 420;

const known = new WeakMap<Ground, readonly Headland[]>();

/**
 * Headlands for lighthouses: rock that the sea is on most sides of, not too far from the
 * road. Asked for twice, by what is built and by the boulders that must not lie there.
 */
export function* headlands(ground: Ground): Generator<void, readonly Headland[]> {
  const before = known.get(ground);
  if (before) return before;
  const { route, shore } = ground.land as CoastLand;
  const found: Headland[] = [];
  for (const { from, to } of stagesOf(route, EVERY)) {
    const places: (Headland & { score: number })[] = [];
    for (let at = from; at < to; at += 60) {
      yield;
      if (route.before(at)) continue;
      const { east, north, heading } = route.sample(at);
      const out = (across: number) => [east + Math.cos(heading) * across, -north + Math.sin(heading) * across] as const;
      for (const side of [-1, 1] as const) {
        if (shore.landward(...out(side * 40)) > 0) continue;
        for (let far = 36; far < FURTHEST; far += 12) {
          const [x, z] = out(side * far);
          const c = shore.inland(x, z);
          if (c < INLAND[0]) break;
          if (c > INLAND[1]) continue;
          let sea = 0;
          for (let k = 0; k < 10; k++) {
            const a = (k / 10) * Math.PI * 2;
            if (shore.inland(x + Math.cos(a) * 85, z + Math.sin(a) * 85) < 0) sea += 0.1;
          }
          places.push({ at, across: side * far, x, z, heading: heading + (side * Math.PI) / 2, y: 0, score: 1.2 * shore.rocky(x, z) + 1.8 * sea - far / 500 });
          break;
        }
      }
    }
    places.sort((a, b) => b.score - a.score || a.at - b.at);
    for (const { score: _, ...place } of places) {
      yield;
      if (ground.roadDistance(place.x, place.z) < LIGHT_RADIUS + 14) continue;
      const heights = Array.from({ length: 9 }, (_, k) => {
        const [r, a] = [k === 0 ? 0 : LIGHT_RADIUS * 0.85, (k / 8) * Math.PI * 2];
        return ground.height(place.x + Math.cos(a) * r, place.z + Math.sin(a) * r);
      });
      const [low, high] = [Math.min(...heights), Math.max(...heights)];
      if (high - low > UNEVEN || low < shore.level + 2) continue;
      found.push({ ...place, y: high - 0.15 });
      break;
    }
  }
  known.set(ground, found);
  return found;
}
