import { CLEAR } from '../../dimensions';
import { fbm, hash2, mix, smoothstep } from '../../noise';
import type { BuildingKind, RoadsideSite } from '../../roadside/plan';
import type { Roadside } from '../biome';

const PER_PAUSE = 40;

export const roadside: Roadside = {
  // Steel nearly everywhere by now; the old stones are left round some of the hairpins.
  barrier: (rail) => {
    const dice = hash2(Math.round(rail.from), rail.side, 7);
    return rail.to - rail.from < 110 && dice < 0.55 ? 'kerb stones' : dice > 0.9 ? 'timber' : 'steel';
  },
  retainingWalls: true,
  chevrons: 20,
  stone: { rock: 0xb5ada0, wall: 0xb5ada0 },
  // Where the wind has nothing to stop it.
  snowPoles: (treeline) => treeline - 90,
  signs,
  settle: huts,
  scatter: boulders,
};

/** The pass has its name and height on a board, and hairpins are numbered. */
function signs({ route, hairpins, addSign }: RoadsideSite) {
  const height = (at: number) => route.sample(at).elevation;
  let highest = 0;
  for (let at = 0; at < route.length; at += 10) if (height(at) > height(highest)) highest = at;
  addSign(highest, 'summit', `${passName(route.name)}|${Math.round(height(highest))} m`);
  hairpins.forEach((at, i) => addSign(at, 'hairpin', `${i + 1}|${Math.round(height(at))} m`));
}

/** The route's name if it is that of a pass, and not of somebody's Sunday ride. */
const passName = (name: string): string =>
  name.length <= 24 && /\b(pass|passo|col|colle|puerto|sella|sattel)\b|joch\b|pass\b/i.test(name) ? name : 'Pass';

/** Hay is made on the meadows below; above the trees there are only huts and chapels. */
function* huts({ route, ground, place }: RoadsideSite) {
  for (let i = 0; i * 230 < route.length; i++) {
    yield;
    const dice = (salt: number) => hash2(i, 7, 400 + salt);
    const at = (i + 0.2 + 0.6 * dice(2)) * 230;
    const above = route.sample(at).elevation - ground.treeline;
    if (dice(0) > mix(0.6, 0.22, smoothstep(-200, 60, above))) continue;
    const kind: BuildingKind = dice(3) < 0.12 ? 'shrine' : above > -60 || dice(3) < 0.4 ? 'hut' : 'hay barn';
    const facing = Math.round(dice(4) * 3) * (Math.PI / 2) + (dice(5) - 0.5) * 0.5;
    const side = dice(1) < 0.5 ? -1 : 1;
    // Slopes are uneven: look for a level spot on either side.
    for (let go = 0; go < 6; go++) {
      const across = (go % 2 === 0 ? side : -side) * (26 + 11 * go + 8 * dice(6));
      if (!place(at, across, kind, facing, dice(7), 2.5)) continue;
      if (kind === 'hay barn' && dice(8) < 0.5) place(at + 17, across + 6 * dice(10), 'hay barn', facing + 0.4, dice(11), 2.5);
      break;
    }
  }
}

/** Boulders lie in fields, where they came to rest. */
function* boulders({ route, ground, plan, beside, nearBuilding, retained }: RoadsideSite) {
  for (let i = 0; i * 5 < route.length; i++) {
    if (i % PER_PAUSE === 0) yield;
    if (route.before(i * 5)) continue;
    for (const side of [-1, 1] as const) {
      const dice = (salt: number) => hash2(i, side, 440 + salt);
      const spot = beside(i * 5 + 5 * dice(0), side * (CLEAR.fence + 2.6 + 75 * dice(1) ** 1.5));
      const y = ground.height(spot.x, spot.z);
      const field = smoothstep(0.05, 0.3, fbm(spot.x / 70, spot.z / 70 + 3, 2));
      const loose = Math.max(ground.scree(spot.x, spot.z, y), 0.8 * field);
      if (dice(2) > 0.07 + 0.6 * loose) continue;
      const size = 0.2 + 0.5 * dice(3) + 2.1 * dice(4) ** 7;
      if (ground.roadDistance(spot.x, spot.z) < CLEAR.fence + 1.2 + size * 1.3) continue;
      if (nearBuilding(spot.x, spot.z, 2 + size) || retained(spot.at, side)) continue;
      plan.rocks.push({
        ...spot, y: y - size * 0.22, heading: dice(5) * Math.PI * 2, size, shape: Math.floor(dice(6) * 3),
      });
    }
  }
}
