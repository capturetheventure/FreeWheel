import { angleDelta, emptySample, type Route } from '../../route/route';
import { clearances, CLEAR, ROAD_CLEARANCE } from '../dimensions';
import type { Barrier } from '../biomes/biome';
import type { Ground } from '../ground';
import { fbm } from '../noise';
import { rideSide } from '../road/shape';
import { atOnce } from '../slices';
import type { Obstacles, PlantedTree } from '../plants/placement';
import { onDeck, planDecks, type Deck } from './decks';
import { nearTrack, THING_RADIUS } from './farmyard';

/**
 * What stands beside the road and where, worked out once per route. Only plain
 * numbers: `meshes.ts` turns them into something to look at.
 */

export interface Spot {
  x: number;
  y: number;
  z: number;
  /** Radians clockwise from north, like a route's heading. */
  heading: number;
  /** Metres along the route. */
  at: number;
}

export interface Stretch {
  /** Left is -1, right is 1. */
  side: -1 | 1;
  /** Along the route; `to` may lie past the end of a loop. */
  from: number;
  to: number;
}

export type BuildingKind = 'house' | 'barn' | 'church' | 'hut' | 'hay barn' | 'shrine' | 'refuge' | 'roadhouse' | 'lighthouse';

export interface Building extends Spot {
  kind: BuildingKind;
  /** 0 to 1, picks colours. */
  tone: number;
}

export type ThingKind = 'tractor' | 'trailer' | 'woodpile' | 'trough' | 'garden' | 'lamp';

/** What stands about on a farm or in a village. */
export interface Thing extends Spot {
  kind: ThingKind;
  tone: number;
}

/** A way from the road to a house. `at` is where along the route it leaves. */
export interface Track {
  at: number;
  /** In a straight line, from the edge of the asphalt. */
  points: { x: number; y: number; z: number }[];
  /** Ground worn bare at its end. */
  yard: { x: number; z: number; radius: number } | null;
}

/** Raised and paved, along a village street. */
export interface Pavement extends Stretch {
  /** Along its middle, every metre and a half. */
  points: { x: number; z: number }[];
}

export type YardSite = Pick<RoadsidePlan, 'tracks' | 'things' | 'buildings'>;

export interface Sign extends Spot {
  text: string;
  /** `hairpin` numbers a bend, `summit` names the highest point; both say how high it is. */
  kind: 'distance' | 'climb' | 'descent' | 'hairpin' | 'summit' | 'kangaroo' | 'floodway';
}

export interface Rock extends Spot {
  size: number;
  /** 0 to 2 are boulders, 3 is a termite mound. */
  shape: number;
}

/** Something that marks the edge of the road; tall ones show above snow. */
export interface Post extends Spot {
  tall: boolean;
}

export interface Rail extends Stretch {
  kind: Barrier;
}

export interface RoadsidePlan {
  /** Where the road passes over another one. */
  decks: Deck[];
  posts: Post[];
  rails: Rail[];
  fences: Stretch[];
  walls: Stretch[];
  /** Masonry that holds back the slope above the road. */
  retaining: Stretch[];
  /** Red and white arrows round the outside of sharp bends. `turn` is the way to go. */
  chevrons: (Spot & { turn: -1 | 1 })[];
  signs: Sign[];
  buildings: Building[];
  tracks: Track[];
  things: Thing[];
  pavements: Pavement[];
  bales: Spot[];
  rocks: Rock[];
  avenues: PlantedTree[];
}

/** Ground radius each kind needs to itself. */
export const BUILDING_RADIUS: Record<BuildingKind, number> = {
  house: 8.5, barn: 12, church: 14.2, hut: 9.5, 'hay barn': 5.5, shrine: 5, refuge: 13, roadhouse: 14, lighthouse: 11.5,
};

/** Route distance between the places where guard rails and fences are decided. */
const STEP = 4;
/** Far enough out to see how the ground falls beyond the level strip. */
const DROP_AT = 17;
/** Places looked at before the work can be interrupted: well below a millisecond's worth each. */
const PER_STEP = 40;

/** Metres that stay free between a building and the road's centre, and between two buildings. */
export interface Closeness {
  road: number;
  apart: number;
}
const LOOSE: Closeness = { road: CLEAR.building, apart: 3 };

/** What a biome gets to add its own things to the plan. */
export interface RoadsideSite {
  route: Route;
  ground: Ground;
  /** So far. */
  plan: RoadsidePlan;
  /** Where hairpins begin, along the route. */
  hairpins: readonly number[];
  /** The spot `across` metres right of the road's centre, at the road's height. */
  beside(at: number, across: number): Spot;
  /** Whether a spot really is that far from every stretch of road. */
  isClear(spot: Spot, distance: number): boolean;
  wooded(spot: Spot): number;
  flatness(spot: Spot): number;
  /** Near a building, or what belongs to one. */
  nearBuilding(x: number, z: number, radius: number): boolean;
  /** Whether there is masonry there. */
  retained(at: number, side: number): boolean;
  /** Puts it up at the edge of the road that is ridden on, or a little further on. */
  addSign(at: number, kind: Sign['kind'], text: string): void;
  /**
   * Puts up a building if there is room for it on open, fairly level ground.
   * `turn` is relative to the road, `uneven` how far the ground may fall across it, `close`
   * how near to the road and to each other buildings may stand: in a village, nearer.
   */
  place(at: number, across: number, kind: BuildingKind, turn: number, dice: number, uneven?: number, close?: Closeness): Building | null;
}

export const planRoadside = (route: Route, ground: Ground): RoadsidePlan =>
  atOnce(planRoadsideInSteps(route, ground));

/** How often `planRoadsideInSteps` pauses for each kilometre, about: tells how far it is. */
export const PAUSES_PER_KM = 75;

/** Takes some 25 ms per kilometre, so it can be interrupted. */
export function* planRoadsideInSteps(route: Route, ground: Ground): Generator<void, RoadsidePlan> {
  const sample = emptySample();
  const { halfWidth } = ground.biome.road;
  const clear = clearances(halfWidth);
  const style = ground.biome.roadside;

  /** The spot `across` metres right of the road's centre. */
  const beside = (at: number, across: number): Spot => {
    route.sample(at, sample);
    const x = sample.east + Math.cos(sample.heading) * across;
    const z = -sample.north + Math.sin(sample.heading) * across;
    return { x, z, y: sample.elevation, heading: sample.heading, at };
  };
  /**
   * Whether a spot really is that far from the road. On hairpins it can be
   * closer to, or on, another stretch.
   */
  const isFree = (spot: Spot, distance: number) =>
    ground.roadDistance(spot.x, spot.z) > distance - 0.35;
  /** The same for what a road has once. Coming back along it, it is there already. */
  const isClear = (spot: Spot, distance: number) => !route.before(spot.at) && isFree(spot, distance);

  const steps = Math.floor(route.length / STEP);
  const curvature = new Float64Array(steps);
  for (let i = 0; i < steps; i++) {
    if (i % 200 === 0) yield;
    const before = route.sample(i * STEP - 6, sample).heading;
    curvature[i] = angleDelta(before, route.sample(i * STEP + 6, sample).heading) / 12;
  }

  /** Joins the steps where `test` holds into stretches. */
  function* stretches(
    test: (i: number, side: -1 | 1) => boolean,
    { bridge, shortest, extend }: { bridge: number; shortest: number; extend: number },
  ): Generator<void, Stretch[]> {
    const out: Stretch[] = [];
    for (const side of [-1, 1] as const) {
      let open: Stretch | null = null;
      for (let i = 0; i < steps; i++) {
        if (i % PER_STEP === 0) yield;
        if (!test(i, side)) continue;
        const at = i * STEP;
        if (open && at - open.to <= bridge) open.to = at;
        else {
          open = { side, from: at, to: at };
          out.push(open);
        }
      }
    }
    return out
      .filter((s) => s.to - s.from >= shortest)
      .map((s) => ({
        side: s.side,
        from: Math.max(s.from - extend, 0),
        to: Math.min(s.to + extend, route.length),
      }));
  }

  const decks = yield* planDecks(route, ground);
  /** With a little to spare, for the end of the parapet. */
  const bridged = (at: number) => decks.length > 0 && [-2, 2].some((off) => onDeck(decks, at + off));

  // --- Guard rails: where leaving the road would mean a fall ---
  const falls = yield* stretches(
    (i, side) => {
      const spot = beside(i * STEP, side * DROP_AT);
      if (!isClear(spot, DROP_AT)) return false;
      const drop = spot.y - ROAD_CLEARANCE - ground.height(spot.x, spot.z);
      // The outside of a right-hand bend is on the left.
      const outside = -curvature[i]! * side;
      return drop > (outside > 1 / 220 ? 1.7 : 3.4);
    },
    { bridge: 24, shortest: 20, extend: 8 },
  );
  const rails: Rail[] = [];
  for (const fall of falls) {
    yield;
    for (const s of clearParts(fall, clear.rail, beside, (spot, far) => isClear(spot, far) && !bridged(spot.at))) rails.push({ ...s, kind: style.barrier(s) });
  }
  const railed = (at: number, side: number, margin = 3) =>
    rails.some((r) => r.side === side && at > r.from - margin && at < r.to + margin);

  // --- Masonry above the road: in bends, and here and there between them ---
  const holdsBack = (i: number, side: -1 | 1) => {
    const spot = beside(i * STEP, side * clear.wall);
    const behind = beside(i * STEP, side * (clear.wall + 2.6));
    if (!isClear(behind, clear.wall + 2.6)) return false;
    if (ground.height(behind.x, behind.z) - (spot.y - ROAD_CLEARANCE) < 1) return false;
    return Math.abs(curvature[i]!) > 1 / 110 || fbm((i * STEP) / 260 + side * 20, 7.7, 2) > 0.02;
  };
  const retaining: Stretch[] = [];
  if (style.retainingWalls) {
    for (const slope of yield* stretches(holdsBack, { bridge: 12, shortest: 16, extend: 0 })) {
      yield;
      retaining.push(...clearParts(slope, clear.wall + 0.7, beside, isClear));
    }
  }
  const retained = (at: number, side: number) =>
    retaining.some((r) => r.side === side && at > r.from - 4 && at < r.to + 4);

  // --- Marker posts, closer together in bends ---
  const posts: Post[] = [];
  const poles = style.snowPoles(ground.treeline);
  let sinceLast = Infinity;
  for (let i = 0; i < steps; i++) {
    if (i % PER_STEP === 0) yield;
    sinceLast += STEP;
    if (sinceLast < (Math.abs(curvature[i]!) > 1 / 160 ? 24 : 48)) continue;
    sinceLast = 0;
    for (const side of [-1, 1] as const) {
      const spot = beside(i * STEP, side * clear.post);
      const tall = spot.y > poles;
      // Snow buries a rail, but not the poles beside it.
      if ((tall || !railed(spot.at, side)) && isClear(spot, clear.post) && !bridged(spot.at)) posts.push({ ...spot, tall });
    }
  }

  // --- Arrows round sharp bends ---
  const chevrons: RoadsidePlan['chevrons'] = [];
  let lastChevron = -Infinity;
  for (let i = 0; i < steps; i++) {
    if (i % PER_STEP === 0) yield;
    const bend = curvature[i]!;
    if (Math.abs(bend) < 1 / 85 || i * STEP - lastChevron < style.chevrons) continue;
    const turn = bend > 0 ? 1 : -1;
    const spot = beside(i * STEP, -turn * clear.sign);
    if (!isClear(spot, clear.sign) || bridged(spot.at)) continue;
    lastChevron = i * STEP;
    chevrons.push({ ...spot, turn });
  }

  const plan: RoadsidePlan = {
    decks, posts, rails, retaining, chevrons, fences: [], walls: [], signs: [], buildings: [], tracks: [], things: [], pavements: [], bales: [], rocks: [], avenues: [],
  };
  const addSign = (at: number, kind: Sign['kind'], text: string) => {
    // Move along a little if the spot isn't free.
    for (let shift = 0; shift <= 32; shift += 8) {
      const spot = beside(at + shift, rideSide(ground.biome.road) * clear.sign);
      const taken =
        plan.chevrons.some((c) => Math.hypot(c.x - spot.x, c.z - spot.z) < 6) ||
        plan.signs.some((s) => Math.hypot(s.x - spot.x, s.z - spot.z) < 12);
      if (taken || !isFree(spot, clear.sign) || bridged(spot.at)) continue;
      plan.signs.push({ ...spot, kind, text });
      return;
    }
  };
  const wooded = (spot: Spot) =>
    ground.wood(spot.x, spot.z, ground.height(spot.x, spot.z), flatness(ground, spot.x, spot.z));
  const place = (at: number, across: number, kind: BuildingKind, turn: number, dice: number, uneven = 2, close = LOOSE) => {
    const spot = beside(at, across);
    const radius = BUILDING_RADIUS[kind];
    // Past the ends of the route nothing is ever built.
    if (at < 0 || at >= route.length || route.before(at)) return null;
    if (ground.roadDistance(spot.x, spot.z) < close.road + radius) return null;
    if (wooded(spot) > 0.35) return null;
    if (ground.scree(spot.x, spot.z, ground.height(spot.x, spot.z)) > 0.5) return null;
    if (plan.buildings.some((b) => Math.hypot(b.x - spot.x, b.z - spot.z) < radius + BUILDING_RADIUS[b.kind] + close.apart)) {
      return null;
    }
    let low = Infinity;
    let high = -Infinity;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const h = ground.height(spot.x + Math.cos(a) * radius * 0.8, spot.z + Math.sin(a) * radius * 0.8);
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
    if (high - low > uneven) return null;
    // The floor is at the uphill side; the foundation reaches down to the other.
    const building: Building = { ...spot, y: high - 0.15, heading: spot.heading + turn, kind, tone: dice };
    plan.buildings.push(building);
    return building;
  };
  const nearBuilding = (x: number, z: number, radius: number) =>
    plan.buildings.some((b) => Math.hypot(b.x - x, b.z - z) < BUILDING_RADIUS[b.kind] + radius) ||
    plan.things.some((t) => Math.hypot(t.x - x, t.z - z) < THING_RADIUS[t.kind] + radius) ||
    nearTrack(plan, x, z, radius);
  const site: RoadsideSite = {
    route, ground, plan, beside, isClear, wooded, nearBuilding, retained, addSign, place,
    hairpins: hairpins(curvature),
    flatness: (spot) => flatness(ground, spot.x, spot.z),
  };

  // --- Signs ---
  style.signs(site);
  for (let km = 1; km * 1000 < route.length - 50; km++) {
    yield;
    addSign(km * 1000, 'distance', `${km} km`);
  }
  let lastSlope = -Infinity;
  for (let at = 0; at + 200 < route.length; at += 20) {
    if (at % 1000 === 0) yield;
    const here = route.sample(at, sample).elevation;
    const grade = (route.sample(at + 200, sample).elevation - here) / 200;
    if (Math.abs(grade) < 0.05 || at - lastSlope < 700) continue;
    lastSlope = at;
    addSign(at, grade > 0 ? 'climb' : 'descent', `${Math.round(Math.abs(grade) * 100)} %`);
  }

  yield* style.settle(site);

  // --- Fences and dry stone walls along open land ---
  const enclosed = (i: number, side: -1 | 1) => {
    const spot = beside(i * STEP, side * CLEAR.fence);
    return (
      !railed(spot.at, side, 6) &&
      !retained(spot.at, side) &&
      isClear(spot, CLEAR.fence) &&
      wooded(beside(i * STEP, side * (CLEAR.fence + 9))) < 0.3 &&
      !nearBuilding(spot.x, spot.z, 2)
    );
  };
  const wish = (i: number, side: number) => fbm((i * STEP) / 330 + side * 40, 3.3, 2);
  const options = { bridge: STEP, shortest: 36, extend: 0 };
  if (style.enclosures !== false) {
    plan.fences = yield* stretches((i, side) => wish(i, side) > 0.05 && enclosed(i, side), options);
    plan.walls = yield* stretches((i, side) => wish(i, side) < -0.17 && enclosed(i, side), options);
  }

  yield* style.scatter(site);
  return plan;
}

/** Where sharp bends begin that turn the road round, by more than about 130 degrees. */
function hairpins(curvature: Float64Array): number[] {
  const found: number[] = [];
  let turned = 0;
  let from = 0;
  for (let i = 0; i <= curvature.length; i++) {
    const bend = curvature[i] ?? 0;
    if (Math.abs(bend) > 1 / 60 && (turned === 0 || Math.sign(bend) === Math.sign(turned))) {
      if (turned === 0) from = i * STEP;
      turned += bend * STEP;
      continue;
    }
    if (Math.abs(turned) > 2.3) found.push(Math.max(from - 12, 0));
    turned = 0;
  }
  return found;
}

/** Cuts out the parts of a stretch that would run into another bit of road. */
function clearParts(
  stretch: Stretch,
  across: number,
  beside: (at: number, across: number) => Spot,
  isClear: (spot: Spot, distance: number) => boolean,
): Stretch[] {
  const out: Stretch[] = [];
  let from: number | null = null;
  for (let at = stretch.from; at <= stretch.to; at += 2) {
    const clear = isClear(beside(at, stretch.side * across), across);
    if (clear && from === null) from = at;
    const last = at + 2 > stretch.to;
    if (from !== null && (!clear || last)) {
      if (at - from >= 12) out.push({ side: stretch.side, from, to: clear ? at : at - 2 });
      from = null;
    }
  }
  return out;
}

function flatness(ground: Ground, x: number, z: number): number {
  const dx = ground.height(x + 2, z) - ground.height(x - 2, z);
  const dz = ground.height(x, z + 2) - ground.height(x, z - 2);
  return 4 / Math.hypot(dx, dz, 4);
}

/** Keeps wild plants off built things. */
export function createObstacles(plan: RoadsidePlan): Obstacles {
  const size = 32;
  const grid = new Map<string, { x: number; z: number; radius: number }[]>();
  const add = (x: number, z: number, radius: number) => {
    const reach = radius + 6; // the largest radius asked about
    for (let i = Math.floor((x - reach) / size); i <= Math.floor((x + reach) / size); i++) {
      for (let j = Math.floor((z - reach) / size); j <= Math.floor((z + reach) / size); j++) {
        const key = `${i},${j}`;
        const cell = grid.get(key);
        if (cell) cell.push({ x, z, radius });
        else grid.set(key, [{ x, z, radius }]);
      }
    }
  };
  for (const b of plan.buildings) add(b.x, b.z, BUILDING_RADIUS[b.kind]);
  for (const t of plan.things) add(t.x, t.z, THING_RADIUS[t.kind]);
  for (const { points, yard } of plan.tracks) {
    for (const p of points) add(p.x, p.z, 1.5);
    if (yard) add(yard.x, yard.z, yard.radius);
  }
  for (const { points } of plan.pavements) for (const p of points) add(p.x, p.z, 1);
  for (const s of plan.signs) add(s.x, s.z, 1);
  for (const c of plan.chevrons) add(c.x, c.z, 0.8);
  for (const b of plan.bales) add(b.x, b.z, 1);
  for (const r of plan.rocks) add(r.x, r.z, r.size * 0.7);
  for (const t of plan.avenues) add(t.x, t.z, 1);
  return {
    blocked(x, z, radius) {
      const near = grid.get(`${Math.floor(x / size)},${Math.floor(z / size)}`);
      return near?.some((o) => Math.hypot(o.x - x, o.z - z) < o.radius + radius) ?? false;
    },
  };
}
