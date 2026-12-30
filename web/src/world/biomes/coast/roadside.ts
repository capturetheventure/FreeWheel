import { CLEAR } from '../../dimensions';
import { hash2 } from '../../noise';
import type { RoadsideSite } from '../../roadside/plan';
import type { Roadside } from '../biome';
import { headlands } from './headlands';
import type { CoastLand } from './land';

const PER_PAUSE = 40;

export const roadside: Roadside = {
  barrier: () => 'steel',
  retainingWalls: false,
  enclosures: false,
  warnings: 'diamond',
  posts: 'plain',
  chevrons: 18,
  stone: { rock: 0xb59f88, wall: 0xb59f88 },
  snowPoles: () => Infinity,
  signs({ route, addSign }) {
    for (let i = 0; i * 3400 + 500 < route.length; i++) addSign(i * 3400 + 500 + 900 * hash2(i, 5, 660), 'kangaroo', '');
  },
  /** Lighthouses stand where `headlands` says; the boulders on the shore keep off the same places. */
  *settle({ ground, plan }) {
    for (const { across: _, ...spot } of yield* headlands(ground)) plan.buildings.push({ ...spot, kind: 'lighthouse', tone: 0 });
  },
  scatter: stones,
};

/** Granite that looks out of the ground beside the road, most of it on the headlands. */
function* stones({ route, ground, plan, beside, nearBuilding }: RoadsideSite) {
  const { shore } = ground.land as CoastLand;
  for (let i = 0; i * 9 < route.length; i++) {
    if (i % PER_PAUSE === 0) yield;
    if (route.before(i * 9)) continue;
    for (const side of [-1, 1] as const) {
      const dice = (salt: number) => hash2(i, side, 670 + salt);
      const spot = beside(i * 9 + 9 * dice(1), side * (CLEAR.fence + 2 + 45 * dice(2) ** 1.3));
      if (dice(0) > 0.04 + 0.3 * shore.rocky(spot.x, spot.z)) continue;
      const size = 0.2 + 0.9 * dice(4) ** 2.5;
      const y = ground.height(spot.x, spot.z);
      if (y < shore.level + 1 || ground.roadDistance(spot.x, spot.z) < CLEAR.fence + 1 + size || nearBuilding(spot.x, spot.z, size)) continue;
      plan.rocks.push({ ...spot, y: y - size * 0.3, heading: dice(5) * Math.PI * 2, size, shape: Math.floor(dice(6) * 3) });
    }
  }
}
