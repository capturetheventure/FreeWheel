import type { Route } from '../../route/route';

/** Metres at both ends of a route where no landmark stands: it is something to arrive at. */
const ENDS = 150;

export interface Stage {
  from: number;
  to: number;
}

/** Parts of a route that get one landmark each: the whole of it, or one every so many metres. */
export function stagesOf(route: Route, every: number): Stage[] {
  const count = Math.max(1, Math.round(route.length / every));
  const ends = Math.min(ENDS, route.length / 5);
  const long = (route.length - 2 * ends) / count;
  return Array.from({ length: count }, (_, i) => ({ from: ends + i * long, to: ends + (i + 1) * long }));
}
