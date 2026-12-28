import type { Route } from '../route/route';
import { mix } from './noise';

/** Where the water is, seen from a place on the road: what the surf sounds like depends on it. */
export interface Shoreline {
  /** Metres to the water's edge, about. */
  away: number;
  /** Metres above the water. */
  height: number;
  /** Whether the shore there is rock, 1, or a beach, 0. */
  rocky: number;
  /** Which side it is on: 1 to the right of the road, -1 to the left, 0 ahead or behind. */
  side: number;
}

/** What has to be known of the land for that. */
export interface Coast {
  level: number;
  inland(x: number, z: number): number;
  rocky(x: number, z: number): number;
}

/** Metres between the places where it is worked out, once each; it changes slowly in between. */
const STEP = 20;
/** Wide enough not to follow each small bay. */
const REACH = 30;

/** The shoreline from any distance along a route. */
export function shorelineOf(route: Route, coast: Coast): (distance: number) => Shoreline {
  const steps = Math.max(1, Math.round(route.length / STEP));
  const known: Shoreline[] = [];
  const at = (step: number): Shoreline => {
    const i = route.isLoop ? step % steps : Math.min(step, steps);
    return (known[i] ??= look((i / steps) * route.length));
  };
  function look(distance: number): Shoreline {
    const { east: x, north, elevation, heading } = route.sample(distance);
    const z = -north;
    const inland = (dx: number, dz: number) => coast.inland(x + dx, z + dz);
    // The land rises away from the water: the other way is the sea.
    const dx = inland(-REACH, 0) - inland(REACH, 0);
    const dz = inland(0, -REACH) - inland(0, REACH);
    return {
      away: Math.max(inland(0, 0), 0),
      height: Math.max(elevation - coast.level, 0),
      rocky: coast.rocky(x, z),
      side: (dx * Math.cos(heading) + dz * Math.sin(heading)) / (Math.hypot(dx, dz) || 1),
    };
  }
  return (distance) => {
    const place = (route.wrap(distance) / route.length) * steps;
    const step = Math.floor(place);
    const [a, b, t] = [at(step), at(step + 1), place - step];
    return {
      away: mix(a.away, b.away, t),
      height: mix(a.height, b.height, t),
      rocky: mix(a.rocky, b.rocky, t),
      side: mix(a.side, b.side, t),
    };
  };
}
