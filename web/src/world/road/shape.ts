import { givesWay, onFirst } from '../../route/crossings';
import { emptySample, type Route } from '../../route/route';
import type { RoadStyle } from '../biomes/biome';
import { ROAD_HALF_WIDTH, VERGE_DROP, VERGE_WIDTH } from '../dimensions';
import { clamp, noise2, smoothstep } from '../noise';

/**
 * The road's surface compared to the route, which is a smooth line in the
 * middle of a flat ribbon. A real road sheds water to both sides and has
 * settled unevenly; low sun shows it.
 */

/** Fall towards the edges, metres per metre. */
const CAMBER = 0.025;
/** Rounds the crown, so there's no ridge along the centre line. */
const CROWN_ROUNDING = 0.5;
/** Riders keep this far from the middle, so it is where the surface meets the route's own height. */
const RIDING_LINE = 1.7;
/** Highest and lowest the settled ground gets, metres. */
const SETTLED = 0.014;
/** Loops have a start line where both ends of the road must meet. */
const LEVEL_NEAR_START = 14;

/** How far the asphalt stands above the gravel beside it. */
export const EDGE_LIP = 0.035;

/** 1 where riders keep right, -1 where they keep left. */
export const rideSide = ({ keeps }: RoadStyle): 1 | -1 => (keeps === 'left' ? -1 : 1);

/** Where riders are on the road, metres right of its middle. */
export const ridingLine = (style: RoadStyle): number => rideSide(style) * RIDING_LINE;

const crownAt = (across: number) => Math.hypot(across, CROWN_ROUNDING);

export function camber(across: number): number {
  return CAMBER * (crownAt(RIDING_LINE) - crownAt(across));
}

/** Where a road crosses an older one it lies this much lower, so that only one of them is seen. */
const UNDER = 0.02;
const place = emptySample();

/** Height of the asphalt above the route's elevation. */
export function roadHeight(route: Route, distance: number, across: number): number {
  // Where it has been before, there is only the road from then, crossings and all.
  const before = route.before(distance);
  if (before) {
    distance = before.at;
    if (before.turned) across = -across;
  }
  const own = ownHeight(route, distance, across);
  const crossing = route.crossingAt(distance);
  if (!crossing) return own;
  const { east, north, elevation, heading } = route.sample(distance, place);
  const { share } = givesWay(crossing, onFirst(crossing, east, north).across, route.past(crossing, distance));
  if (share === 0) return own;
  // The surface of the older road, over all the width of this one.
  const here = onFirst(crossing, east + Math.cos(heading) * across, north - Math.sin(heading) * across);
  const out = Math.min(Math.max(here.across, -ROAD_HALF_WIDTH), ROAD_HALF_WIDTH);
  const older = ownHeight(route, crossing.first + here.along, out) + crossing.elevation + crossing.gradient * here.along;
  return own + share * (older - UNDER - elevation - own);
}

function ownHeight(route: Route, distance: number, across: number): number {
  const before = route.before(distance);
  if (before?.turned) across = -across;
  const d = before?.at ?? route.wrap(distance);
  const calm = smoothstep(0, LEVEL_NEAR_START, Math.min(d, route.length - d));
  // Waves longer than the mesh's rows can follow: 8 m and more.
  const waves = 0.62 * noise2(d / 13, across / 2.6 + 40) + 0.38 * noise2(d / 8.3 + 70, across / 4);
  return camber(across) + SETTLED * calm * waves;
}

/** How far the asphalt reaches from the centre line; its edge wanders. */
export function roadEdge(distance: number, side: 1 | -1, halfWidth: number): number {
  return halfWidth + 0.09 * noise2(distance / 7.1, side * 31) + 0.05 * noise2(distance / 2.9, side * 57);
}

/** The gravel shoulder and the bank below it: distance from the asphalt's edge, height. */
export function vergeProfile(halfWidth: number): readonly { out: number; up: number }[] {
  const edge = camber(halfWidth) - EDGE_LIP;
  return [
    { out: -0.22, up: edge - 0.03 },
    { out: 0.02, up: edge },
    { out: 0.6, up: edge - 0.045 },
    { out: VERGE_WIDTH, up: -VERGE_DROP },
  ];
}

/** Height of the verge beside the asphalt, relative to the route's elevation. */
export function vergeHeight(fromCentre: number, halfWidth: number): number {
  const out = fromCentre - halfWidth;
  if (out <= 0) return 0;
  if (out >= VERGE_WIDTH) return -Infinity;
  const profile = vergeProfile(halfWidth);
  const next = profile.findIndex((p) => p.out > out);
  const a = profile[next - 1]!;
  const b = profile[next]!;
  return a.up + ((b.up - a.up) * clamp(out - a.out, 0, Infinity)) / (b.out - a.out);
}
