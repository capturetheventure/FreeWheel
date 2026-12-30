import { corridorOf, ROAD_CLEARANCE } from '../dimensions';
import type { Ground } from '../ground';
import { vergeHeight } from '../road/shape';
import { barnShape, SHED } from './barn';
import type { Building, RoadsideSite, Spot, ThingKind, Track, YardSite } from './plan';
import { GARDEN, TRACK_HALF } from './yard';

/** What belongs to a farm: the way there, the yard, and what stands about. Plain numbers, like the rest of the plan. */

/** Steepest way a farmer would lay, rise over run. */
const STEEPEST = 0.2;
/** How far it may lie below or above the land around it, metres. */
const DEEPEST = 3.2;
const STEP = 2;

/** Half the length and depth of the walls of what stands there, with porches and sheds. */
export function footprint({ kind, tone }: Building): readonly [number, number] {
  if (kind === 'barn') {
    const { length, depth } = barnShape(tone);
    return [length / 2 + SHED, depth / 2 + SHED];
  }
  if (kind === 'house') return [6.6, 5.2];
  if (kind === 'church') return [11.8, 8.4];
  if (kind === 'refuge') return [9.2, 9.4];
  if (kind === 'roadhouse') return [12.2, 6.2];
  if (kind === 'lighthouse') return [10, 5];
  return [6.5, 5.5];
}

/** Whether a place is within so many metres of a building's walls. */
export function touches(b: Building, x: number, z: number, margin: number): boolean {
  const [dx, dz] = [x - b.x, z - b.z];
  const [c, s] = [Math.cos(b.heading), Math.sin(b.heading)];
  const [a, d] = footprint(b);
  return Math.abs(dx * c + dz * s) < a + margin && Math.abs(dz * c - dx * s) < d + margin;
}

/** A place in the frame of something that stands there. */
export const local = ({ x, z, heading }: Spot, u: number, v: number): readonly [number, number] =>
  [x + u * Math.cos(heading) - v * Math.sin(heading), z + u * Math.sin(heading) + v * Math.cos(heading)];

/**
 * A track from the edge of the road straight to a place beside it, if nothing is in the way
 * and the ground isn't too steep. `yard` is the radius of the worn ground at its end.
 */
export function layTrack(site: RoadsideSite, at: number, across: number, yard: number): Track | null {
  const { route, plan, ground, beside, isClear } = site;
  if (at < 0 || at >= route.length) return null;
  const side = Math.sign(across);
  const { halfWidth } = ground.biome.road;
  const inTheWay = (spot: Spot) => Math.abs(spot.at - at) < TRACK_HALF + 1.6 && Math.sign(across) === sideOf(site, spot);
  if ([plan.chevrons, plan.signs].some((list) => list.some(inTheWay))) return null;
  if (plan.rails.some((r) => r.side === side && at > r.from - 4 && at < r.to + 4) || site.retained(at, side)) return null;
  if (plan.decks.some((d) => at > d.from - 12 && at < d.to + 12)) return null;
  const reach = Math.abs(across);
  const outs: number[] = [];
  for (let out = halfWidth - 0.15; out < reach; out += STEP) outs.push(out);
  outs.push(reach);
  const spots = outs.map((out) => beside(at, side * out));
  // The land is dug away or filled up for it, but not without end.
  const foot = corridorOf(halfWidth);
  const [from, to] = [beside(at, side * foot), spots.at(-1)!];
  const start = from.y - ROAD_CLEARANCE;
  const end = ground.height(to.x, to.z);
  const length = reach - foot;
  if (length < 6 || Math.abs(end - start) > STEEPEST * length) return null;
  for (const [i, spot] of spots.entries()) {
    const out = outs[i]!;
    if (!isClear(spot, out)) return null;
    if (plan.buildings.some((b) => touches(b, spot.x, spot.z, TRACK_HALF + 0.4))) return null;
    const dug = ground.height(spot.x, spot.z) - (start + ((end - start) * Math.max(out - foot, 0)) / length);
    if (Math.abs(dug) > DEEPEST) return null;
  }
  ground.grade({
    from: { x: from.x, y: start, z: from.z }, to: { x: to.x, y: end, z: to.z }, half: TRACK_HALF + 0.9, yard: yard > 0 ? yard + 1 : 0,
  });
  const points = spots.map(({ x, y, z }, i) => ({ x, z, y: Math.max(ground.height(x, z), y + vergeHeight(outs[i]!, halfWidth)) }));
  // Marker posts give way: here people drive off the road.
  plan.posts = plan.posts.filter((p) => !(Math.abs(p.at - at) < TRACK_HALF + 1 && sideOf(site, p) === side));
  const track: Track = { at, points, yard: yard > 0 ? { x: to.x, z: to.z, radius: yard } : null };
  plan.tracks.push(track);
  return track;
}

function sideOf({ beside }: RoadsideSite, spot: Spot): number {
  const middle = beside(spot.at, 0);
  return Math.sign((spot.x - middle.x) * Math.cos(middle.heading) + (spot.z - middle.z) * Math.sin(middle.heading));
}

/** Room each thing needs around it, metres. */
export const THING_RADIUS: Record<ThingKind, number> = { tractor: 1.9, trailer: 2.6, woodpile: 2, trough: 1.6, garden: 5.5, lamp: 0.4 };

/** Puts something down if there is room for it, on ground that is level enough for it to stand. */
export function putDown(site: RoadsideSite, x: number, z: number, heading: number, kind: ThingKind, tone: number, at: number): boolean {
  const { plan, ground } = site;
  const radius = THING_RADIUS[kind];
  if (ground.roadDistance(x, z) < ground.biome.road.halfWidth + 4 + radius) return false;
  if (plan.things.some((t) => Math.hypot(t.x - x, t.z - z) < THING_RADIUS[t.kind] + radius)) return false;
  if (kind === 'garden') {
    const here = { x, z, heading } as Spot;
    for (const u of [-1, 0, 1]) for (const v of [-1, 1]) {
      const [cx, cz] = local(here, u * GARDEN[0], v * GARDEN[1]);
      if (plan.buildings.some((b) => touches(b, cx, cz, 0.1)) || nearTrack(plan, cx, cz, 0.4)) return false;
    }
  } else if (plan.buildings.some((b) => touches(b, x, z, radius * 0.75))) return false;
  if (unevenness(ground, x, z, radius) > (kind === 'garden' ? 1.6 : 0.5)) return false;
  // Nothing hangs in the air: it stands as high as the middle, and has some depth below it.
  plan.things.push({ x, y: ground.height(x, z), z, heading, at, kind, tone });
  return true;
}

function unevenness(ground: Ground, x: number, z: number, radius: number): number {
  let [low, high] = [Infinity, -Infinity];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    const h = ground.height(x + Math.cos(a) * radius, z + Math.sin(a) * radius);
    low = Math.min(low, h);
    high = Math.max(high, h);
  }
  return high - low;
}

/** Whether a place is on a track or a yard, or that close to one. */
export function nearTrack({ tracks }: YardSite, x: number, z: number, margin: number): boolean {
  return tracks.some(({ points, yard }) => {
    if (yard && Math.hypot(yard.x - x, yard.z - z) < yard.radius + margin) return true;
    const [a, b] = [points[0]!, points.at(-1)!];
    // They run straight.
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = Math.min(Math.max(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0), 1);
    return Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < TRACK_HALF + margin;
  });
}

/** A garden behind a house, or beside it, or before it, wherever there is room. */
export function addGarden(site: RoadsideSite, house: Building, tone: number): void {
  const [a, b] = footprint(house);
  const tries = [[0, -(b + GARDEN[1]) + 0.9, 0], [a + GARDEN[1] + 0.3, 0, Math.PI / 2], [-(a + GARDEN[1] + 0.3), 0, Math.PI / 2], [0, b + GARDEN[1] + 0.6, 0]] as const;
  for (const [u, v, turn] of tries) {
    const [x, z] = local(house, u, v);
    if (putDown(site, x, z, house.heading + turn, 'garden', tone, house.at)) return;
  }
}

/** Everything round a farmhouse and its barn. `dice` gives numbers from 0 to 1 that belong to this farm. */
export function addFarmyard(site: RoadsideSite, house: Building, barn: Building | null, dice: (salt: number) => number): void {
  const { beside, plan } = site;
  const middle = beside(house.at, 0);
  const across = (house.x - middle.x) * Math.cos(middle.heading) + (house.z - middle.z) * Math.sin(middle.heading);
  const radius = barn ? 5.5 : 3.6;
  // Between the two, or on the other side of the house.
  const beyond = barn ? (house.at + barn.at) / 2 - house.at : 11.5;
  let yard: Track | null = null;
  for (const along of barn ? [beyond, beyond + 2, beyond - 2, -11.5] : [beyond, -beyond]) {
    yard = layTrack(site, house.at + along, across + Math.sign(across) * 2, radius);
    if (yard) break;
  }
  addGarden(site, house, dice(1));
  const [a, b] = footprint(house);
  // Firewood at an end of the house, or behind it.
  for (const [u, v, turn] of [[-(a + 0.9), 0, Math.PI / 2], [a + 0.9, 0, Math.PI / 2], [0, -(b + 1), 0]] as const) {
    const [x, z] = local(house, u + Math.sign(u) * 0.7, v - (v === 0 ? 0 : 0.7));
    if (!nearTrack(plan, x, z, 0.8) && putDown(site, x, z, house.heading + turn, 'woodpile', dice(2), house.at)) break;
  }
  if (!yard?.yard) return;
  const { x, z } = yard.yard;
  const wanted: ThingKind[] = barn ? [dice(3) < 0.6 ? 'tractor' : 'trailer', 'trough'] : [dice(3) < 0.3 ? 'trailer' : 'trough'];
  if (barn && dice(4) < 0.35) wanted.push(wanted[0] === 'tractor' ? 'trailer' : 'tractor');
  for (const [i, kind] of wanted.entries()) {
    for (let go = 0; go < 8; go++) {
      const turn = middle.heading + (across > 0 ? 0 : Math.PI) + (dice(10 + i) - 0.5) * 1.2 + (go * Math.PI) / 4;
      const r = radius - 0.4 + (go > 3 ? 1.6 : 0);
      if (putDown(site, x + Math.cos(turn) * r, z + Math.sin(turn) * r, turn + Math.PI / 2 + (dice(20 + i) - 0.5) * 0.7, kind, dice(30 + i), house.at)) break;
    }
  }
}
