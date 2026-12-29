import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { CLEAR, clearances, ROAD_HALF_WIDTH } from '../dimensions';
import { createGround } from '../ground';
import { ridingLine } from '../road/shape';
import { mountainPass, switchback } from '../testRoutes';
import { BUILDING_RADIUS, createObstacles, planRoadside, type Stretch } from './plan';

describe.each([
  ['demo loop', new Route(createDemoRoute())],
  ['switchback', switchback()],
  ['mountain pass', mountainPass()],
  ['alpine pass', mountainPass('alpine')],
])('roadside of the %s', (_name, route) => {
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const { halfWidth } = ground.biome.road;
  const clear = clearances(halfWidth);

  it('puts nothing on any stretch of road', () => {
    const standing = [plan.posts, plan.chevrons, plan.signs, plan.bales, plan.rocks, plan.avenues].flat();
    for (const { x, z } of standing) {
      expect(ground.roadDistance(x, z)).toBeGreaterThan(halfWidth + 0.3);
    }
    for (const { x, z, kind } of plan.buildings) {
      expect(ground.roadDistance(x, z)).toBeGreaterThan(ROAD_HALF_WIDTH + BUILDING_RADIUS[kind]);
    }
    const alongside = (stretches: Stretch[], across: number) => {
      for (const { side, from, to } of stretches) {
        expect(to).toBeGreaterThan(from);
        for (let d = from; d <= to; d += 2) {
          const s = route.sample(d);
          const x = s.east + Math.cos(s.heading) * across * side;
          const z = -s.north + Math.sin(s.heading) * across * side;
          expect(ground.roadDistance(x, z)).toBeGreaterThan(halfWidth + 0.3);
        }
      }
    };
    alongside(plan.rails, clear.rail);
    alongside(plan.retaining, clear.wall);
    alongside(plan.fences, CLEAR.fence);
    alongside(plan.walls, CLEAR.fence);
  });

  it('is the same every time', () => {
    expect(planRoadside(route, createGround(route))).toEqual(plan);
  });
});

it('secures the drops of a mountain pass and marks its hairpins', () => {
  const route = mountainPass();
  const plan = planRoadside(route, createGround(route));
  expect(plan.rails.length).toBeGreaterThan(0);
  expect(plan.chevrons.length).toBeGreaterThan(7);
  expect(plan.signs.some((s) => s.kind === 'climb' && s.text === '9 %')).toBe(true);
});

it.each([
  ['countryside', 1],
  ['alpine', 1],
  ['outback', -1],
  ['coast', -1],
] as const)('signs whole kilometres on the side that is ridden on in the %s', (biome, side) => {
  const route = new Route({ ...createDemoRoute(), biome });
  const ground = createGround(route);
  const { signs } = planRoadside(route, ground);
  expect(Math.sign(ridingLine(ground.biome.road))).toBe(side);
  const distances = signs.filter((s) => s.kind === 'distance');
  expect(distances.map((s) => s.text)).toEqual(['1 km', '2 km', '3 km']);
  for (const sign of distances) {
    const s = route.sample(sign.at);
    const right = (sign.x - s.east) * Math.cos(s.heading) + (sign.z + s.north) * Math.sin(s.heading);
    expect(right).toBeCloseTo(side * clearances(ground.biome.road.halfWidth).sign, 1);
  }
});

it('knows what is in the way', () => {
  const route = new Route(createDemoRoute());
  const plan = planRoadside(route, createGround(route));
  const { blocked } = createObstacles(plan);
  const house = plan.buildings[0]!;
  expect(blocked(house.x + 5, house.z, 0)).toBe(true);
  expect(blocked(1e5, 1e5, 4)).toBe(false);
});
