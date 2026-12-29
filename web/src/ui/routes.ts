import type { BiomeName, RouteInfo } from '../net/protocol';
import { formatAbout, secondsFor, STEADY_SHARE_OF_FTP } from '../ride/pace';
import { alongEvenly, type Course } from './profile';
import type { Rider } from './settings';

export const LANDSCAPES: Record<BiomeName, string> = {
  countryside: 'Countryside',
  alpine: 'High mountains',
  outback: 'Outback',
  coast: 'Coast',
};

/** Made by `scripts/route-pictures.mjs`: by route, and by landscape for all others. */
const PICTURES = import.meta.glob<string>('./pictures/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});
const pictureNamed = (name: string): string | undefined => PICTURES[`./pictures/${name}.webp`];

export const pictureOfLand = (biome: BiomeName): string => pictureNamed(biome)!;

/** What the land looks like along a route: its own view, as long as it has its own land. */
export function pictureOf({
  id,
  source,
  biome,
  chosen_biome,
}: Pick<RouteInfo, 'id' | 'source' | 'biome' | 'chosen_biome'>): string {
  const own = source === 'standard' && chosen_biome == null ? pictureNamed(id) : undefined;
  return own ?? pictureOfLand(biome);
}

/** For the rider asked about last. Hundreds of long routes take a second to go through. */
const reckoned = new WeakMap<Course, { by: string; seconds: number | null }>();

/** What a rider keeps up for hours. */
export const steadyWatts = (ftpW: number): number => ftpW * STEADY_SHARE_OF_FTP;

/** How long a rider needs for a course at a pace they could keep up for hours. */
export function steadySeconds(course: Course, { riderKg, bikeKg, ftpW }: Rider): number | null {
  const pace = { massKg: riderKg + bikeKg, powerW: steadyWatts(ftpW) };
  const by = `${pace.massKg} ${pace.powerW}`;
  const known = reckoned.get(course);
  if (known?.by === by) return known.seconds;
  const seconds = secondsFor(course, pace);
  reckoned.set(course, { by, seconds });
  return seconds;
}

const courses = new WeakMap<RouteInfo['profile'], Course>();

/** The course of a route in the list, always the same one. */
export function courseOf({ profile, total_distance_m }: RouteInfo): Course {
  const course = courses.get(profile) ?? alongEvenly(profile, total_distance_m);
  courses.set(profile, course);
  return course;
}

export function timeFor(course: Course, rider: Rider): string | null {
  const seconds = steadySeconds(course, rider);
  return seconds === null ? null : formatAbout(seconds);
}

/** `null`: either. */
export interface RouteFilter {
  climbs: 'flat' | 'hilly' | null;
  length: 'short' | 'long' | null;
  land: BiomeName | null;
  own: boolean;
}

export const NO_FILTER: RouteFilter = { climbs: null, length: null, land: null, own: false };

/** Metres of climbing per kilometre from which a route is a hilly one. */
const HILLY_M_PER_KM = 10;
export const SHORT_MIN = 45;

export function fits(route: RouteInfo, filter: RouteFilter, rider: Rider): boolean {
  if (filter.own && route.source !== 'own') return false;
  if (filter.land !== null && route.biome !== filter.land) return false;
  if (filter.climbs !== null) {
    const hilly = route.climbing_m / (route.total_distance_m / 1000) >= HILLY_M_PER_KM;
    if (hilly !== (filter.climbs === 'hilly')) return false;
  }
  if (filter.length !== null) {
    // Without an end, for somebody who never gets there: not a short one.
    const minutes = (steadySeconds(courseOf(route), rider) ?? Infinity) / 60;
    if (minutes <= SHORT_MIN !== (filter.length === 'short')) return false;
  }
  return true;
}
