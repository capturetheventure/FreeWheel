import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { Route } from '../route/route';
import { FINE_CELL, ROAD_HALF_WIDTH, VERGE_DROP, VERGE_WIDTH } from './dimensions';
import { createGround, type Ground } from './ground';
import { ROOT_SIZE, TILE_CELLS, tilesFor } from './terrainTiles';
import { mountainPass, switchback } from './testRoutes';

/** Height of the terrain mesh (not the smooth function) with 4 m cells. */
function meshHeight(ground: Ground, x: number, z: number): number {
  const x0 = Math.floor(x / FINE_CELL) * FINE_CELL;
  const z0 = Math.floor(z / FINE_CELL) * FINE_CELL;
  const u = (x - x0) / FINE_CELL;
  const v = (z - z0) / FINE_CELL;
  const h = (i: number, j: number) => ground.height(x0 + i * FINE_CELL, z0 + j * FINE_CELL);
  // Same diagonal as the index buffer in terrain.ts.
  return u + v <= 1
    ? h(0, 0) + u * (h(1, 0) - h(0, 0)) + v * (h(0, 1) - h(0, 0))
    : h(1, 1) + (1 - u) * (h(0, 1) - h(1, 1)) + (1 - v) * (h(1, 0) - h(1, 1));
}

describe.each([
  ['demo loop', new Route(createDemoRoute())],
  ['switchback', switchback()],
  ['mountain pass', mountainPass()],
  ['alpine pass', mountainPass('alpine')],
])('ground under the %s', (_name, route) => {
  const ground = createGround(route);

  it('never covers the asphalt and never leaves a gap below the verge', () => {
    for (let d = 0; d < route.length; d += 3) {
      const s = route.sample(d);
      for (const across of [-1, -0.5, 0, 0.5, 1]) {
        const offset = across * ROAD_HALF_WIDTH;
        const x = s.east + Math.cos(s.heading) * offset;
        const z = -s.north + Math.sin(s.heading) * offset;
        expect(meshHeight(ground, x, z)).toBeLessThan(s.elevation - 0.03);
      }
      for (const side of [-1, 1]) {
        const offset = side * (ROAD_HALF_WIDTH + VERGE_WIDTH);
        const x = s.east + Math.cos(s.heading) * offset;
        const z = -s.north + Math.sin(s.heading) * offset;
        expect(meshHeight(ground, x, z)).toBeGreaterThan(s.elevation - VERGE_DROP);
      }
    }
  });

  it('is drawn with fine tiles wherever the road goes', () => {
    for (let d = 0; d < route.length; d += 20) {
      const s = route.sample(d);
      const rx = Math.floor(s.east / ROOT_SIZE) * ROOT_SIZE;
      const rz = Math.floor(-s.north / ROOT_SIZE) * ROOT_SIZE;
      const tile = tilesFor(ground, rx, rz).find(
        (t) =>
          s.east >= t.x && s.east < t.x + t.size && -s.north >= t.z && -s.north < t.z + t.size,
      );
      expect(tile!.size / TILE_CELLS).toBe(FINE_CELL);
    }
  });
});

it('has hills away from the road but no cliffs', () => {
  const ground = createGround(new Route(createDemoRoute()));
  let lowest = Infinity;
  let highest = -Infinity;
  let steepest = 0;
  for (let x = -3000; x < 2000; x += 50) {
    for (let z = -2500; z < 2500; z += 50) {
      const h = ground.height(x, z);
      lowest = Math.min(lowest, h);
      highest = Math.max(highest, h);
      steepest = Math.max(steepest, Math.abs(ground.height(x + 1, z) - h));
    }
  }
  expect(highest - lowest).toBeGreaterThan(60);
  expect(steepest).toBeLessThan(1.2);
});

it('gives gentle routes gentle country and mountain routes mountains', () => {
  const span = (route: Route) => {
    const ground = createGround(route);
    let low = Infinity;
    let high = -Infinity;
    for (let x = -8000; x <= 8000; x += 400) {
      for (let z = -8000; z <= 8000; z += 400) {
        const h = ground.height(x, z);
        low = Math.min(low, h);
        high = Math.max(high, h);
      }
    }
    return high - low;
  };
  const flat = new Route({
    id: 'f', name: 'f', total_distance_m: 2000, is_loop: false,
    points: [0, 1000, 2000].map((d) => ({ distance_m: d, x_m: d, y_m: 0, elevation_m: 5 })),
  });
  expect(span(flat)).toBeLessThan(260);
  expect(span(mountainPass())).toBeGreaterThan(700);
});

it('leads up or down from the road in banks, not walls', () => {
  const route = new Route(createDemoRoute());
  const ground = createGround(route);
  for (let d = 0; d < route.length; d += 15) {
    const s = route.sample(d);
    for (const side of [-1, 1]) {
      let previous = Infinity;
      for (let across = 0; across < 60; across += 1) {
        const x = s.east + Math.cos(s.heading) * across * side;
        const z = -s.north + Math.sin(s.heading) * across * side;
        const h = ground.height(x, z);
        if (previous !== Infinity) expect(Math.abs(h - previous)).toBeLessThan(1.2); // 50°
        previous = h;
      }
    }
  }
});

it('measures the distance to the road', () => {
  const route = new Route(createDemoRoute());
  const ground = createGround(route);
  for (let d = 0; d < route.length; d += 97) {
    const s = route.sample(d);
    const at = (across: number) =>
      ground.roadDistance(
        s.east + Math.cos(s.heading) * across,
        -s.north + Math.sin(s.heading) * across,
      );
    expect(at(0)).toBeLessThan(0.1);
    expect(at(9)).toBeCloseTo(9, 0);
    expect(at(-9)).toBeCloseTo(9, 0);
  }
});

it('lets roads through hills run along a slope, and roads over a plain stay level', () => {
  const steepest = (climb: number) => {
    const points = [];
    // A zigzag, so that one side of each leg is the way up.
    for (let d = 0; d <= 3000; d += 10) {
      const leg = Math.floor(d / 1000);
      const along = d % 1000;
      points.push({
        distance_m: d, x_m: leg % 2 === 0 ? along : 1000 - along, y_m: leg * 300 + along * 0.3,
        elevation_m: 100 + (climb * d) / 3000,
      });
    }
    const route = new Route({ id: 'z', name: 'z', total_distance_m: 3000, is_loop: false, points });
    const { land } = createGround(route);
    return Math.abs((land.hillside?.(40) ?? 0) - (land.hillside?.(-40) ?? 0));
  };
  expect(steepest(10)).toBe(0);
  expect(steepest(150)).toBeGreaterThan(8);
  expect(steepest(150)).toBeLessThan(20);
});
