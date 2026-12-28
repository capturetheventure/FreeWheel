import { CLEAR } from '../../dimensions';
import { hash2 } from '../../noise';
import type { RoadsideSite } from '../../roadside/plan';
import type { Roadside } from '../biome';
import { creek } from './land';

const PER_PAUSE = 40;
/** The shape of rock that is a termite mound. */
export const MOUND = 3;

export const roadside: Roadside = {
  barrier: () => 'steel',
  retainingWalls: false,
  enclosures: false,
  warnings: 'diamond',
  posts: 'plain',
  chevrons: 18,
  stone: { rock: 0xa5522f, wall: 0xa5522f },
  snowPoles: () => Infinity,
  signs,
  *settle() {},
  scatter: litter,
};

/** Kangaroos every few kilometres, and a warning where a creek would come over the road. */
function signs({ route, beside, addSign }: RoadsideSite) {
  let last = -Infinity;
  for (let at = 0; at < route.length; at += 30) {
    const { x, z } = beside(at, 0);
    if (creek(x, z) < 0.6 || at - last < 1500) continue;
    last = at;
    addSign(Math.max(at - 150, 0), 'floodway', 'FLOODWAY');
  }
  for (let i = 0; i * 2600 + 350 < route.length; i++) addSign(i * 2600 + 350 + 700 * hash2(i, 3, 460), 'kangaroo', '');
}

/** Stones, more of them near the rock, and termite mounds in groups. */
function* litter({ route, ground, plan, beside }: RoadsideSite) {
  for (let i = 0; i * 9 < route.length; i++) {
    if (i % PER_PAUSE === 0) yield;
    if (route.before(i * 9)) continue;
    for (const side of [-1, 1] as const) {
      const dice = (salt: number) => hash2(i, side, 470 + salt);
      const mounds = hash2(Math.floor((i * 9) / 700), side, 480) < 0.3;
      if (dice(0) > (mounds ? 0.16 : 0.07)) continue;
      const spot = beside(i * 9 + 9 * dice(1), side * (CLEAR.fence + 3 + 60 * dice(2) ** 1.4));
      const mound = mounds && dice(3) < 0.75;
      const size = mound ? 0.5 + 0.9 * dice(4) : 0.15 + 0.5 * dice(4) ** 3;
      if (ground.roadDistance(spot.x, spot.z) < CLEAR.fence + 1.2 + size) continue;
      plan.rocks.push({
        ...spot, y: ground.height(spot.x, spot.z) - size * (mound ? 0.1 : 0.25), heading: dice(5) * Math.PI * 2, size,
        shape: mound ? MOUND : Math.floor(dice(6) * 3),
      });
    }
  }
}
