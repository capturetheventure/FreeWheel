import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { CLEAR } from '../dimensions';
import { createGround, type Ground } from '../ground';
import { BUILDING_RADIUS, createObstacles, planRoadside } from '../roadside/plan';
import type { SurfacePoint } from '../terrain';
import { mountainPass, plainLap, switchback } from '../testRoutes';
import { plantTufts } from './grass';
import { CELL, MIN_FLATNESS, plantCell, type Plant } from './placement';
import { isLow } from './species';

const nothing = { blocked: () => false };

function surfaceOf(ground: Ground) {
  return (x: number, z: number, out: SurfacePoint) => {
    out.y = ground.height(x, z);
    const dx = ground.height(x + 1, z) - ground.height(x - 1, z);
    const dz = ground.height(x, z + 1) - ground.height(x, z - 1);
    out.flatness = 2 / Math.hypot(dx, dz, 2);
    return true;
  };
}

/** Cells the road passes through. */
function cellsAlong(route: Route, size: number): [number, number][] {
  const cells = new Map<string, [number, number]>();
  for (let d = 0; d < route.length; d += size / 2) {
    const s = route.sample(d);
    const cell: [number, number] = [Math.floor(s.east / size), Math.floor(-s.north / size)];
    cells.set(cell.join(), cell);
  }
  return [...cells.values()];
}

describe.each([
  ['demo loop', new Route(createDemoRoute())],
  ['switchback', switchback()],
  ['mountain pass', mountainPass()],
  ['alpine pass', mountainPass('alpine')],
  ['outback lap', plainLap('outback')],
  ['outback pass', mountainPass('outback')],
  ['coast lap', plainLap('coast')],
  ['coast pass', mountainPass('coast')],
])('plants along the %s', (_name, route) => {
  const ground = createGround(route);
  const surface = surfaceOf(ground);
  const plan = planRoadside(route, ground);
  const obstacles = createObstacles(plan);
  const plants: Plant[] = cellsAlong(route, CELL).flatMap(
    ([x, z]) => plantCell(ground, obstacles, surface, x, z)!,
  );

  it('keep off the road and its shoulder', () => {
    expect(plants.length).toBeGreaterThan(0);
    for (const plant of plants) {
      const clear = isLow(plant.species) ? CLEAR.bush : CLEAR.tree;
      expect(ground.roadDistance(plant.x, plant.z)).toBeGreaterThanOrEqual(clear);
    }
  });

  it('stand on the ground, and not on slopes too steep for them', () => {
    const point = { y: 0, flatness: 1 };
    for (const plant of plants) {
      surface(plant.x, plant.z, point);
      expect(Math.abs(plant.y - point.y)).toBeLessThan(0.2);
      expect(point.flatness).toBeGreaterThanOrEqual(MIN_FLATNESS);
    }
  });

  it('keep out of buildings', () => {
    for (const building of plan.buildings) {
      for (const plant of plants) {
        const d = Math.hypot(plant.x - building.x, plant.z - building.z);
        expect(d).toBeGreaterThan(BUILDING_RADIUS[building.kind]);
      }
    }
  });

  it('include no grass on the asphalt', () => {
    // Every fourth place: thousands of tufts in each, planted alike everywhere.
    const cells = cellsAlong(route, 16).filter((_, i) => i % 4 === 0).slice(0, 7);
    let nearest = Infinity;
    for (const [x, z] of cells) {
      const { place, count } = plantTufts(ground, nothing, surface, x, z)!;
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        nearest = Math.min(nearest, ground.roadDistance(x * 16 + place[i * 4]!, z * 16 + place[i * 4 + 2]!));
      }
    }
    expect(nearest).toBeGreaterThan(ground.biome.road.halfWidth + 0.5);
  });
});

describe('planting', () => {
  const ground = createGround(new Route(createDemoRoute()));
  const surface = surfaceOf(ground);

  it('is the same every time, in any order', () => {
    const again = createGround(new Route(createDemoRoute()));
    const first = [plantCell(ground, nothing, surface, 1, -2), plantCell(ground, nothing, surface, -3, 1)];
    const second = [
      plantCell(again, nothing, surfaceOf(again), -3, 1),
      plantCell(again, nothing, surfaceOf(again), 1, -2),
    ];
    expect(second.reverse()).toEqual(first);
    expect(plantTufts(ground, nothing, surface, 1, -1)).toEqual(plantTufts(again, nothing, surface, 1, -1));
  });

  it('puts every plant in its own cell, so neighbours never double up', () => {
    const seen = new Set<string>();
    for (let x = -4; x < 4; x++) {
      for (let z = -4; z < 4; z++) {
        for (const plant of plantCell(ground, nothing, surface, x, z)!) {
          expect([Math.floor(plant.x / CELL), Math.floor(plant.z / CELL)]).toEqual([x, z]);
          const id = `${plant.x},${plant.z}`;
          expect(seen.has(id)).toBe(false);
          seen.add(id);
        }
      }
    }
  });

  it('leaves both woods and open stretches', () => {
    const counts: number[] = [];
    for (let x = -12; x < 4; x++) {
      for (let z = -8; z < 8; z++) counts.push(plantCell(ground, nothing, surface, x, z)!.length);
    }
    counts.sort((a, b) => a - b);
    const at = (share: number) => counts[Math.floor(counts.length * share)]!;
    expect(at(0.2)).toBeLessThan(12);
    expect(at(0.95)).toBeGreaterThan(5 * Math.max(at(0.3), 1));
  });

  it('waits for ground that is not there yet', () => {
    expect(plantCell(ground, nothing, () => false, 0, 0)).toBeNull();
  });
});
