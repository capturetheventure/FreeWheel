import type { BiomeName, RouteLoaded } from '../net/protocol';
import type { LookName } from '../world/look/looks';

/**
 * The light in which each route that comes with FreeWheel is at its best. Its picture is
 * taken in it (`scripts/route-pictures.mjs`), and rides on it start in it unless the rider
 * wants another. By landscape: in another one, a route has another picture.
 */
export const LIGHT: Record<BiomeName, Record<string, LookName>> = {
  countryside: {
    'demo-loop': 'day',
    'polder-ring': 'golden',
    'heather-hills': 'golden',
    'three-walls': 'day',
    'long-way-round': 'day',
  },
  alpine: { 'larch-pass': 'golden' },
  outback: { 'saltbush-straight': 'morning', 'ember-dome': 'golden' },
  coast: { 'cuttlebone-coast': 'day', 'lantern-head': 'golden' },
};

/** Of all other routes, and of the pictures of the landscapes. */
export const USUAL_LIGHT: LookName = 'day';

export function lightOf(road: Pick<RouteLoaded, 'id' | 'biome'> | null): LookName {
  const own = LIGHT[road?.biome ?? 'countryside'];
  return road && Object.hasOwn(own, road.id) ? own[road.id]! : USUAL_LIGHT;
}
