import { hash2 } from '../../noise';
import { ROAD_CLEARANCE } from '../../dimensions';
import { OAK } from '../../plants/species';
import { addGarden } from '../../roadside/farmyard';
import type { Pavement, RoadsideSite } from '../../roadside/plan';
import { stagesOf } from '../../roadside/stages';

/** One on a short route, and one so often on a long one, metres. */
const EVERY = 14_000;
/** Metres to either side of the church that a village can reach. */
export const VILLAGE = 78;
/** Metres between the places looked at. */
const STEP = 26;
/** Fewer houses than this are no village. */
const FEWEST = 6;
/** Houses stand close to the street and to each other. */
const CLOSE = { road: 6, apart: -1.2 };
/** As much as a foundation can take. */
const UNEVEN = 2.4;
/** Middle of the pavement, beyond the asphalt. */
const PAVED = 1;

/**
 * Villages that the road runs through, with a church in the middle, where the land beside
 * the road is most level. Tells where along the route they are.
 */
export function* villages(site: RoadsideSite): Generator<void, number[]> {
  const { plan, route } = site;
  const found: number[] = [];
  const cost: number[] = [];
  for (let i = 0; i * STEP < route.length; i++) {
    if (i % 10 === 0) yield;
    cost.push(costAt(site, i * STEP));
  }
  const reach = Math.round(VILLAGE / STEP);
  for (const { from, to } of stagesOf(route, EVERY)) {
    const places: { at: number; cost: number }[] = [];
    for (let i = Math.ceil(from / STEP); i * STEP < to; i++) {
      let sum = 0;
      if (found.some((village) => Math.abs(village - i * STEP) < EVERY / 2)) continue;
      for (let k = -reach; k <= reach; k++) sum += cost[i + k] ?? Infinity;
      places.push({ at: i * STEP, cost: sum });
    }
    places.sort((a, b) => a.cost - b.cost || a.at - b.at);
    const tried: number[] = [];
    let best = { at: 0, houses: 0 };
    for (const { at, cost } of places) {
      if (cost === Infinity || tried.length === 5 || best.houses >= FEWEST + 2) break;
      if (tried.some((t) => Math.abs(t - at) < VILLAGE)) continue;
      yield;
      tried.push(at);
      const before = plan.buildings.length;
      const houses = build(site, at);
      plan.buildings.length = before;
      if (houses > best.houses) best = { at, houses };
    }
    if (best.houses < FEWEST) continue;
    yield;
    const first = plan.buildings.length;
    build(site, best.at);
    furnish(site, best.at, first);
    found.push(best.at);
  }
  return found;
}

/** How bad it is to build beside the road there. */
function costAt({ route, ground, plan, beside, retained }: RoadsideSite, at: number): number {
  if (route.before(at)) return Infinity;
  let cost = 0;
  for (const side of [-1, 1] as const) {
    if (plan.rails.some((r) => r.side === side && at > r.from - 12 && at < r.to + 12) || retained(at, side)) return Infinity;
    for (const across of [16, 30]) {
      const spot = beside(at, side * across);
      const y = ground.height(spot.x, spot.z);
      cost += Math.abs(y - spot.y + ROAD_CLEARANCE);
      if (across === 16) cost += 3 * ground.wood(spot.x, spot.z, y, 1);
      // Another road is there.
      if (ground.roadDistance(spot.x, spot.z) < across - 2) cost += 4;
    }
  }
  return plan.decks.some((d) => at > d.from - 12 && at < d.to + 12) ? Infinity : cost;
}

/** Puts up the church and what houses there is room for, and counts them. */
function build({ place }: RoadsideSite, at: number): number {
  const dice = (n: number, salt: number) => hash2(Math.round(at / STEP) * 64 + n, 11, 750 + salt);
  const side = dice(0, 0) < 0.5 ? -1 : 1;
  // Fronts look at the street.
  const facing = (s: number) => (s * Math.PI) / 2;
  if (!place(at, side * 21, 'church', facing(side), dice(0, 1), UNEVEN, CLOSE)) return 0;
  let houses = 0;
  // Across from the church the street is open: the green.
  const spots = [[side, 22.5], [side, 39], [side, 55.5], [side, 72], [-side, 19], [-side, 35.5], [-side, 52], [-side, 68.5]] as const;
  for (const [i, [s, along]] of spots.entries()) {
    for (const way of [-1, 1] as const) {
      const n = 1 + i * 2 + (way + 1) / 2;
      // It thins out towards its ends.
      if (dice(n, 0) < (along > 60 ? 0.45 : along > 45 ? 0.15 : 0)) continue;
      const turn = facing(s) + (dice(n, 1) < 0.28 ? Math.PI / 2 : 0) + (dice(n, 2) - 0.5) * 0.12;
      const where = at + way * (along + 1.2 * dice(n, 3));
      if (place(where, s * (15.2 + 2.2 * dice(n, 4)), 'house', turn, dice(n, 5), UNEVEN, CLOSE)) houses++;
      if (along > 25 && along < 60 && dice(n, 6) < 0.4) {
        place(where + 5 * (dice(n, 7) - 0.5), s * (37 + 5 * dice(n, 8)), dice(n, 9) < 0.35 ? 'barn' : 'house', turn, dice(n, 10), UNEVEN, CLOSE);
      }
    }
  }
  return houses;
}

/** Pavements and lamps along the street, gardens, and a trough under an oak across from the church. */
function furnish(site: RoadsideSite, at: number, first: number): void {
  const { route, ground, plan, beside, isClear } = site;
  const { halfWidth } = ground.biome.road;
  const own = plan.buildings.slice(first);
  const church = own[0]!;
  const street = own.filter((b) => b.kind === 'house' && ground.roadDistance(b.x, b.z) < 20);
  const from = Math.max(Math.min(...street.map((b) => b.at), church.at - 6) - 8, 2);
  const to = Math.min(Math.max(...street.map((b) => b.at), church.at + 6) + 8, route.length - 2);
  const outOf = (spot: { x: number; z: number; at: number }) => {
    const middle = beside(spot.at, 0);
    return Math.sign((spot.x - middle.x) * Math.cos(middle.heading) + (spot.z - middle.z) * Math.sin(middle.heading));
  };
  for (const side of [-1, 1] as const) {
    const out = halfWidth + PAVED;
    const steps = Math.ceil((to - from) / 1.5);
    const points = Array.from({ length: steps + 1 }, (_, i) => beside(from + ((to - from) * i) / steps, side * out));
    if (!points.every((p) => isClear(p, out))) continue;
    const pavement: Pavement = { side, from, to, points: points.map(({ x, z }) => ({ x, z })) };
    plan.pavements.push(pavement);
    plan.posts = plan.posts.filter((p) => p.at < from || p.at > to || outOf(p) !== side);
    for (let d = from + 9 + (side > 0 ? 14 : 0); d < to - 4; d += 28) {
      const spot = beside(d, side * (halfWidth + 1.45));
      if ([plan.signs, plan.chevrons].some((list) => list.some((s) => Math.hypot(s.x - spot.x, s.z - spot.z) < 1.5))) continue;
      plan.things.push({ ...spot, kind: 'lamp', tone: 0 });
    }
  }
  for (const [i, house] of own.entries()) {
    if (house.kind === 'house' && hash2(i, Math.round(at), 770) < 0.35) addGarden(site, house, hash2(i, Math.round(at), 771));
  }
  const across = -outOf(church);
  const tree = beside(at + 3, across * 16.5);
  if (site.nearBuilding(tree.x, tree.z, 1.5) || ground.roadDistance(tree.x, tree.z) < 14) return;
  plan.avenues.push({ x: tree.x, z: tree.z, species: OAK });
  const trough = beside(at - 1.5, across * 13);
  plan.things.push({ ...trough, y: ground.height(trough.x, trough.z), heading: trough.heading + Math.PI / 2, kind: 'trough', tone: 0 });
}
