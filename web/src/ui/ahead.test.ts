import { expect, it } from 'vitest';
import { MockRoutes } from '../net/mockRoutes';
import type { RouteLoaded } from '../net/protocol';
import { createDemoRoute } from '../route/demoRoute';
import { createRoadAhead, VIEW_AHEAD_M, VIEW_BEHIND_M } from './ahead';

/** Straight road from gradients in percent, one per 500 m. */
const route = (gradients: number[], is_loop = false): RouteLoaded => {
  let elevation_m = 100;
  const points = [{ distance_m: 0, x_m: 0, y_m: 0, elevation_m }];
  for (let d = 50; d <= gradients.length * 500; d += 50) {
    elevation_m += gradients[Math.ceil(d / 500) - 1]! / 2;
    points.push({ distance_m: d, x_m: 0, y_m: d, elevation_m });
  }
  return { id: 'r', name: 'R', is_loop, total_distance_m: gradients.length * 500, points };
};

const near = (value: number, target: number, by: number) =>
  expect(Math.abs(value - target)).toBeLessThanOrEqual(by);

it('announces the next climb and how steep it is', () => {
  const cue = createRoadAhead(route([0, 0, 6, 6, 0, -5])).cue(300);
  expect(cue.kind).toBe('climb');
  near(cue.inM, 700, 50);
  near(cue.lengthM, 1000, 100);
  near(cue.gradientPct, 6, 0.5);
});

it('counts down to the top, then moves on to the descent', () => {
  const road = createRoadAhead(route([0, 6, 6, 0, -5]));
  const climbing = road.cue(1200);
  expect(climbing).toMatchObject({ kind: 'climb', inM: 0 });
  near(climbing.lengthM, 300, 50);
  expect(road.cue(1520)).toMatchObject({ kind: 'descent' });
  expect(road.cue(2300).gradientPct).toBeLessThan(-4);
});

it('makes one climb of two with a short flat between, and ignores a ramp', () => {
  const steps = (elevations: number[]): RouteLoaded => ({
    ...route([0]),
    total_distance_m: (elevations.length - 1) * 100,
    points: elevations.map((elevation_m, i) => ({
      distance_m: i * 100, x_m: 0, y_m: i * 100, elevation_m,
    })),
  });
  const joined = createRoadAhead(steps([0, 0, 6, 12, 18, 18, 24, 30, 36, 36, 36, 36])).cue(150);
  near(joined.lengthM, 650, 100);
  expect(createRoadAhead(steps([0, 0, 0, 0, 1.5, 1.5, 1.5, 1.5, 1.5])).cue(0).kind).toBe('flat');
});

it('sees a climb across the start line of a loop', () => {
  const road = createRoadAhead(route([6, 0, -6, -6, 0, 6], true));
  const cue = road.cue(2700);
  expect(cue).toMatchObject({ kind: 'climb', inM: 0 });
  near(cue.lengthM, 800, 60);
  near(road.cue(100).lengthM, 400, 60);
  expect(road.leftM(2700)).toBeCloseTo(300);
  expect(road.view(2900).finishX).toBeNull();
});

it('has nothing to announce before a flat finish, and shows where that is', () => {
  const road = createRoadAhead(route([6, 0, 0, 0]));
  expect(road.cue(800)).toMatchObject({ kind: 'flat', inM: 0 });
  expect(road.cue(800).lengthM).toBeCloseTo(1200);
  expect(road.leftM(800)).toBeCloseTo(1200);
  expect(road.view(800).finishX).toBeCloseTo((VIEW_BEHIND_M + 1200) / (VIEW_AHEAD_M + VIEW_BEHIND_M));
  expect(createRoadAhead(route([0, 0, 0, 0, 0, 0])).view(0).finishX).toBeNull();
});

it('counts a climb down to a finish on its top', () => {
  const road = createRoadAhead(route([0, 6]));
  expect(road.cue(980)).toMatchObject({ kind: 'climb', inM: 0 });
  expect(road.cue(980).lengthM).toBeCloseTo(20);
  expect(road.cue(1000).kind).toBe('flat');
});

it('keeps the rider in place and inside the picture, all the way round', () => {
  const demo = createDemoRoute();
  const road = createRoadAhead(demo);
  let before = road.view(0).rider.y;
  for (let d = 0; d < demo.total_distance_m; d += 7) {
    const { rider, line, shades } = road.view(d);
    expect(rider.x).toBeCloseTo(VIEW_BEHIND_M / (VIEW_AHEAD_M + VIEW_BEHIND_M));
    expect(rider.y).toBeGreaterThan(0);
    expect(rider.y).toBeLessThan(1);
    near(rider.y, before, 0.04); // no jumps
    before = rider.y;
    expect(line + shades.join('')).not.toContain('NaN');
  }
});

it('draws steeper road in another shade', () => {
  const { shades } = createRoadAhead(route([0, 3, 6, 10])).view(0);
  expect(shades.every((path) => path !== '')).toBe(true);
  expect(createRoadAhead(route([-6, -6, 0, 0])).view(0).shades.slice(1)).toEqual(['', '', '']);
});

it('announces the climbs that are timed, and counts them down to the very top', () => {
  const data = route([0, 6, 6, 0, -5]);
  const climbs = [{ name: 'The climb', start_m: 530, length_m: 930, gain_m: 55 }];
  const road = createRoadAhead({ ...data, climbs });
  expect(road.cue(330)).toMatchObject({ kind: 'climb', inM: 200, lengthM: 930 });
  expect(road.cue(1455)).toMatchObject({ kind: 'climb', inM: 0, lengthM: 5 });
  expect(road.cue(1461)).toMatchObject({ kind: 'descent' });
});

it('agrees with the timing on every route that ships', async () => {
  const routes = new MockRoutes(() => {}, () => {});
  await routes.load();
  for (const { id } of routes.list().routes) {
    routes.handle({ type: 'routes.select', data: { route_id: id } }, false, () => {});
    const { climbs = [], total_distance_m: length } = routes.selected!;
    const road = createRoadAhead(routes.selected!);
    for (const { start_m, length_m } of climbs) {
      const before = road.cue((start_m - 20 + length) % length);
      if (start_m >= 20) {
        near(before.inM, 20, 1); // nothing else is announced this close to a foot
        near(before.lengthM, length_m, 1);
      }
      for (const share of [0.01, 0.5, 0.99]) {
        const cue = road.cue((start_m + share * length_m) % length);
        expect(cue).toMatchObject({ kind: 'climb', inM: 0 });
        near(cue.lengthM, (1 - share) * length_m, 1);
      }
    }
  }
});

it('shows the ghost where it is in sight', () => {
  const road = createRoadAhead(route([0, 4, 0, 0, 0, 0, 0, 0]));
  const { rider, ghost } = road.view(1000, 400);
  near(ghost!.x - rider.x, 400 / (VIEW_AHEAD_M + VIEW_BEHIND_M), 1e-6);
  expect(road.view(1000, -150).ghost!.x).toBeLessThan(rider.x);
  expect(road.view(1000, -VIEW_BEHIND_M - 1).ghost).toBeNull();
  expect(road.view(1000, VIEW_AHEAD_M + 1).ghost).toBeNull();
  expect(road.view(1000).ghost).toBeNull();
  // Over the start line of a loop, but not beyond the end of a road.
  expect(createRoadAhead(route([0, 0, 0, 0, 0, 0], true)).view(2900, 300).ghost).not.toBeNull();
  expect(road.view(3900, 300).ghost).toBeNull();
});
