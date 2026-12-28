import { expect, it } from 'vitest';
import type { RouteLoaded } from '../net/protocol';
import { createDemoRoute } from '../route/demoRoute';
import { createProfile } from './profile';

const route = (elevations: number[], spacing = 100): RouteLoaded => ({
  id: 'r',
  name: 'R',
  is_loop: false,
  total_distance_m: (elevations.length - 1) * spacing,
  points: elevations.map((elevation_m, i) => ({
    distance_m: i * spacing,
    x_m: 0,
    y_m: i * spacing,
    elevation_m,
  })),
});

it('adds up the climbs and finds the steepest', () => {
  const profile = createProfile(route([100, 105, 103, 111]));
  expect(profile.climbM).toBe(13);
  expect(profile.steepestPct).toBeCloseTo(8);
  expect(profile).toMatchObject({ lowestM: 100, highestM: 111 });
});

it('places a rider between two points', () => {
  const profile = createProfile(route([0, 100]));
  const start = profile.at(0);
  const end = profile.at(100);
  const middle = profile.at(50);
  expect(middle.x).toBe(0.5);
  expect(middle.y).toBeCloseTo((start.y + end.y) / 2);
  expect(end.y).toBe(1);
  expect(profile.at(9999)).toEqual(end);
});

it('keeps a flat route flat and a long one short', () => {
  const flat = createProfile(route([50, 50.2, 50, 50.1]));
  expect(flat.at(100).y - flat.at(0).y).toBeLessThan(0.01);
  const long = createProfile(route(Array.from({ length: 20_000 }, (_, i) => i % 90)));
  expect(long.area.length).toBeLessThan(6000);
  expect(createProfile(createDemoRoute()).area).not.toContain('NaN');
});
