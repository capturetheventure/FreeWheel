import { readdirSync, readFileSync, statSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { RouteInfo } from '../net/protocol';
import { courseOf, fits, LANDSCAPES, NO_FILTER, pictureOf, pictureOfLand, steadySeconds } from './routes';
import { DEFAULTS } from './settings';

const route = (change: Partial<RouteInfo> = {}): RouteInfo => ({
  ...{ id: 'larch-pass', name: 'Larch Pass', description: null, source: 'standard' },
  ...{ total_distance_m: 10_000, is_loop: false, biome: 'alpine', chosen_biome: null },
  ...{ climbing_m: 500, steepest_pct: 9, profile: [0, 250, 500] },
  ...change,
});

it('has a picture of every route it ships and of every landscape, in little space', () => {
  const folder = new URL('./pictures/', import.meta.url);
  const pictures = readdirSync(folder);
  const routes = readdirSync(new URL('../../../routes/data', import.meta.url))
    .filter((name) => name.endsWith('.gpx'))
    .map((name) => name.replace('.gpx', '.webp'));
  const lands = Object.keys(LANDSCAPES).map((biome) => `${biome}.webp`);
  expect(pictures.sort()).toEqual([...routes, ...lands].sort());
  const bytes = pictures.reduce((sum, name) => sum + statSync(new URL(name, folder)).size, 0);
  expect(bytes).toBeLessThan(600_000);
  for (const name of pictures) {
    expect(readFileSync(new URL(name, folder)).subarray(8, 12).toString()).toBe('WEBP');
  }
});

it('shows a route in the land it goes through', () => {
  expect(pictureOf(route())).toContain('larch-pass');
  expect(pictureOf(route({ chosen_biome: 'coast', biome: 'coast' }))).toBe(pictureOfLand('coast'));
  // A rider's file may be called the same as one of ours.
  expect(pictureOf(route({ source: 'own' }))).toBe(pictureOfLand('alpine'));
  // A route that is newer than this page.
  expect(pictureOf(route({ id: 'unheard-of' }))).toBe(pictureOfLand('alpine'));
});

it('finds routes by what they ask of the rider', () => {
  const { rider } = DEFAULTS;
  const hilly = route();
  const flat = route({ climbing_m: 20, profile: [0, 10, 0], biome: 'coast', source: 'own' });
  const long = route({ total_distance_m: 80_000, climbing_m: 100, profile: [0, 50, 0] });
  const found = (filter: Partial<typeof NO_FILTER>) =>
    [hilly, flat, long].map((r) => fits(r, { ...NO_FILTER, ...filter }, rider));
  expect(found({})).toEqual([true, true, true]);
  expect(found({ climbs: 'flat' })).toEqual([false, true, true]);
  expect(found({ climbs: 'hilly' })).toEqual([true, false, false]);
  expect(found({ length: 'short' })).toEqual([false, true, false]); // 500 m up take their time
  expect(found({ length: 'long' })).toEqual([true, false, true]);
  expect(found({ land: 'coast' })).toEqual([false, true, false]);
  expect(found({ own: true })).toEqual([false, true, false]);
  expect(found({ own: true, land: 'alpine' })).toEqual([false, false, false]);
});

it('reckons a route anew only for another rider', () => {
  const one = route();
  expect(courseOf({ ...one })).toBe(courseOf(one)); // as long as its profile is the same
  const { rider } = DEFAULTS;
  const seconds = steadySeconds(courseOf(one), rider)!;
  expect(steadySeconds(courseOf(one), { ...rider, ftpW: rider.ftpW * 2 })).toBeLessThan(seconds);
  expect(steadySeconds(courseOf(one), rider)).toBe(seconds);
});
