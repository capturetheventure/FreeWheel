import { describe, expect, it } from 'vitest';
import type { RouteLoaded } from '../net/protocol';
import { createDemoRoute } from './demoRoute';
import { angleDelta, Route } from './route';

function route(points: [number, number, number, number][], is_loop = false): Route {
  return new Route({
    id: 't',
    name: 't',
    is_loop,
    total_distance_m: points.at(-1)![0],
    points: points.map(([distance_m, x_m, y_m, elevation_m]) => ({
      distance_m,
      x_m,
      y_m,
      elevation_m,
    })),
  });
}

const east = route([
  [0, 0, 0, 10],
  [100, 100, 0, 15],
  [200, 200, 0, 20],
]);

describe('a straight 5 % climb heading east', () => {
  it('interpolates position, heading and gradient', () => {
    const s = east.sample(130);
    expect(s.east).toBeCloseTo(130);
    expect(s.north).toBeCloseTo(0);
    expect(s.elevation).toBeCloseTo(16.5);
    expect(s.heading).toBeCloseTo(Math.PI / 2);
    expect(s.gradient).toBeCloseTo(0.05);
  });

  it('stops positions at the ends but continues the road beyond them', () => {
    expect(east.wrap(-5)).toBe(0);
    expect(east.wrap(999)).toBe(200);
    expect(east.sample(-20)).toMatchObject({ east: -20, elevation: 9 });
    expect(east.sample(220).elevation).toBeCloseTo(21);
  });
});

it('keeps elevation between its neighbours', () => {
  const r = route([
    [0, 0, 0, 0],
    [50, 0, 50, 0],
    [100, 0, 100, 30],
    [150, 0, 150, 30],
    [200, 0, 200, 5],
  ]);
  for (let d = 0; d <= 200; d++) {
    const { elevation } = r.sample(d);
    expect(elevation).toBeGreaterThanOrEqual(-1e-9);
    expect(elevation).toBeLessThanOrEqual(30 + 1e-9);
  }
  expect(r.sample(25).elevation).toBeCloseTo(0);
});

it('has a finite heading where an out-and-back turns round', () => {
  const r = route([
    [0, 0, 0, 0],
    [100, 0, 100, 0],
    [200, 0, 0, 0],
  ]);
  expect(Number.isFinite(r.sample(100).heading)).toBe(true);
  expect(r.sample(50).heading).toBeCloseTo(0);
  expect(Math.abs(r.sample(150).heading)).toBeCloseTo(Math.PI);
});

describe('the demo loop', () => {
  const data = createDemoRoute();
  const demo = new Route(data);

  it('is a few km with real climbs, descents and bends', () => {
    let steepest = 0;
    let deepest = 0;
    let right = 0;
    let left = 0;
    for (let d = 0; d < demo.length; d += 5) {
      const { gradient } = demo.sample(d);
      const k = demo.curvature(d);
      steepest = Math.max(steepest, gradient);
      deepest = Math.min(deepest, gradient);
      right = Math.max(right, k);
      left = Math.min(left, k);
    }
    expect(demo.length).toBeGreaterThan(3000);
    expect(demo.length).toBeLessThan(6000);
    expect(steepest).toBeGreaterThan(0.05);
    expect(steepest).toBeLessThan(0.12);
    expect(deepest).toBeLessThan(-0.05);
    expect(right).toBeGreaterThan(1 / 300);
    expect(left).toBeLessThan(-1 / 300);
    expect(Math.max(right, -left)).toBeLessThan(1 / 25);
  });

  it('is continuous everywhere, including across the start line', () => {
    let previous = demo.sample(-20);
    for (let d = -19.5; d < demo.length + 20; d += 0.5) {
      const s = demo.sample(d);
      const moved = Math.hypot(s.east - previous.east, s.north - previous.north);
      expect(moved).toBeCloseTo(0.5, 1);
      expect(Math.abs(angleDelta(previous.heading, s.heading))).toBeLessThan(0.03);
      expect(Math.abs(s.gradient - previous.gradient)).toBeLessThan(0.004);
      previous = { ...s };
    }
  });

  it('closes whether or not the backend repeats the first point', () => {
    const open: RouteLoaded = { ...data, points: data.points.slice(0, -1) };
    const r = new Route(open);
    expect(r.length).toBeCloseTo(demo.length);
    for (const d of [0, 7, r.length - 3]) {
      expect(r.sample(d).east).toBeCloseTo(demo.sample(d).east, 3);
    }
  });

  it('closes a loop that misses its start', () => {
    const points = data.points.map((p) => ({ ...p }));
    points.at(-1)!.x_m += 8;
    const r = new Route({ ...data, points });
    const a = r.sample(r.length - 0.001);
    const b = r.sample(0);
    expect(Math.hypot(a.east - b.east, a.north - b.north)).toBeLessThan(0.01);
  });
});
