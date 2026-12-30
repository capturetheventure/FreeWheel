import { CLEAR } from '../../dimensions';
import { cropAt, fieldEdge } from '../../landcover';
import { fbm, hash2, smoothstep } from '../../noise';
import { BIRCH, OAK } from '../../plants/species';
import { addFarmyard } from '../../roadside/farmyard';
import type { RoadsideSite } from '../../roadside/plan';
import type { Roadside } from '../biome';
import { VILLAGE, villages } from './village';

/** Steps between pauses: well below a millisecond's worth. */
const PER_PAUSE = 40;

export const roadside: Roadside = {
  barrier: () => 'steel',
  retainingWalls: false,
  chevrons: 14,
  stone: { rock: 0x8d877b, wall: 0x9b9488 },
  snowPoles: () => Infinity,
  signs() {},
  *settle(site) {
    yield* hamlets(site, yield* villages(site));
  },
  *scatter(site) {
    yield* avenues(site);
    yield* bales(site);
    yield* rocks(site);
  },
};

/** Farms and houses in loose groups, away from the villages. */
function* hamlets(site: RoadsideSite, taken: readonly number[]) {
  const { route, place } = site;
  for (let i = 0; i * 230 < route.length; i++) {
    yield;
    const dice = (salt: number) => hash2(i, 7, 400 + salt);
    if (dice(0) > 0.62) continue;
    const side = dice(1) < 0.5 ? -1 : 1;
    const at = (i + 0.2 + 0.6 * dice(2)) * 230;
    if (taken.some((village) => Math.abs(village - at) < VILLAGE + 60)) continue;
    // Fronts face the road, give or take.
    const facing = Math.round(dice(4) * 3) * (Math.PI / 2) + (dice(5) - 0.5) * 0.3;
    const across = 27 + 34 * dice(6);
    // A church needs more room than a house.
    if (dice(3) < 0.13 && place(at, side * (across + 6), 'church', facing, dice(7), 2.4)) continue;
    const house = place(at, side * across, 'house', facing, dice(7));
    if (!house) continue;
    const barn = dice(8) < 0.7 ? place(at + 24 + 8 * dice(9), side * (across + 12 * dice(10)), 'barn', facing + Math.PI / 2, dice(11)) : null;
    if (dice(12) < 0.45) place(at - 26 - 10 * dice(13), side * (across + 6 + 14 * dice(14)), 'house', facing, dice(15));
    yield;
    addFarmyard(site, house, barn, (salt) => hash2(i, 9, 340 + salt));
  }
}

/** Rows of trees somebody planted. */
function* avenues({ route, plan, beside, isClear, wooded, nearBuilding }: RoadsideSite) {
  const churches = plan.buildings.filter((b) => b.kind === 'church');
  for (let i = 0; i * 13 < route.length; i++) {
    const at = i * 13;
    // Nobody hides a church.
    if (churches.some((c) => Math.abs(c.at - at) < 30)) continue;
    if (i % PER_PAUSE === 0) yield;
    const wish = fbm(at / 420 + 90, 1.7, 2);
    if (wish < 0.12) continue;
    for (const side of [-1, 1] as const) {
      const spot = beside(at, side * (CLEAR.tree + 1.6));
      if (!isClear(spot, CLEAR.tree + 1.6) || nearBuilding(spot.x, spot.z, 4)) continue;
      if (wooded(beside(at, side * 20)) > 0.3) continue;
      if (hash2(i, side, 410) < 0.06) continue; // gaps where one has died
      plan.avenues.push({ x: spot.x, z: spot.z, species: hash2(Math.floor(at / 1500), 1, 411) < 0.5 ? BIRCH : OAK });
    }
  }
}

/** Round bales on harvested fields. */
function* bales({ route, ground, plan, beside, flatness, wooded, nearBuilding }: RoadsideSite) {
  for (let i = 0; i * 90 < route.length; i++) {
    if (route.before(i * 90)) continue;
    yield;
    for (const side of [-1, 1] as const) {
      const middle = beside(i * 90, side * 55);
      const crop = cropAt(middle.x, middle.z);
      if ((crop !== 'hay' && crop !== 'wheat') || hash2(i, side, 420) > 0.55) continue;
      for (let k = 0; k < 9; k++) {
        const spot = beside(
          i * 90 + ((k % 3) - 1) * 19 + 7 * hash2(i * 9 + k, side, 421),
          side * (30 + Math.floor(k / 3) * 21 + 6 * hash2(i * 9 + k, side, 422)),
        );
        const farmed = ground.farm(spot.x, spot.z, flatness(spot), wooded(spot));
        if (farmed < 0.9 || fieldEdge(spot.x, spot.z) < 5 || cropAt(spot.x, spot.z) !== crop) continue;
        if (ground.roadDistance(spot.x, spot.z) < 18 || nearBuilding(spot.x, spot.z, 3)) continue;
        plan.bales.push({
          ...spot,
          y: ground.height(spot.x, spot.z),
          heading: hash2(i * 9 + k, side, 423) * Math.PI,
        });
      }
    }
  }
}

/** On banks, and now and then in a meadow. */
function* rocks({ route, ground, plan, beside, flatness, wooded, nearBuilding }: RoadsideSite) {
  for (let i = 0; i * 7 < route.length; i++) {
    if (i % PER_PAUSE === 0) yield;
    for (const side of [-1, 1] as const) {
      const dice = (salt: number) => hash2(i, side, 430 + salt);
      const spot = beside(i * 7 + 6 * dice(0), side * (CLEAR.fence + 2.5 + 34 * dice(1) ** 1.6));
      if (ground.roadDistance(spot.x, spot.z) < CLEAR.fence + 2) continue;
      const flat = flatness(spot);
      const chance = 0.05 + 0.6 * smoothstep(0.93, 0.8, flat);
      if (dice(2) > chance || nearBuilding(spot.x, spot.z, 2)) continue;
      if (ground.farm(spot.x, spot.z, flat, wooded(spot)) > 0.4) continue;
      const size = 0.25 + 1.1 * dice(3) ** 3;
      plan.rocks.push({
        ...spot,
        y: ground.height(spot.x, spot.z) - size * 0.25,
        heading: dice(4) * Math.PI * 2,
        size,
        shape: Math.floor(dice(5) * 3),
      });
    }
  }
}
