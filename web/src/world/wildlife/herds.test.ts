import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { createGround } from '../ground';
import { createObstacles, planRoadside } from '../roadside/plan';
import { atOnce } from '../slices';
import { mountainPass, plainLap } from '../testRoutes';
import { BEAST_BONES, BEASTS, growingBeast, writeHold, type BeastName } from './beasts';
import { Grazer } from './grazers';
import { planHerds } from './herds';
import { createPads, KEEP_OFF, planMobs } from './mobs';

const planned = (route: Route) => {
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const obstacles = createObstacles(plan);
  const mobs = atOnce(planMobs(route, ground, obstacles));
  return { ground, plan, obstacles, mobs, herds: atOnce(planHerds(route, ground, obstacles, plan, mobs)) };
};

describe.each([
  ['demo loop', new Route(createDemoRoute()), ['cow', 'sheep']],
  ['plain', plainLap(), ['cow', 'sheep']],
  ['alpine pass', mountainPass('alpine'), ['cow']],
  ['outback', plainLap('outback'), ['emu']],
] as const)('herds along the %s', (_name, route, kinds) => {
  const { ground, plan, obstacles, mobs, herds } = planned(route);
  const animals = herds.flatMap((herd) => herd.animals.map((animal) => ({ ...animal, herd })));

  it('keeps them off the road, out of the way of everything and apart', () => {
    for (const { x, z, herd } of animals) {
      expect(kinds).toContain(herd.kind);
      expect(ground.roadDistance(x, z)).toBeGreaterThan(KEEP_OFF);
      expect(obstacles.blocked(x, z, 1)).toBe(false);
      expect(Math.abs(ground.height(x + 1, z) - ground.height(x - 1, z))).toBeLessThan(1);
      for (const other of herd.animals) {
        if (other.x !== x) expect(Math.hypot(other.x - x, other.z - z)).toBeGreaterThanOrEqual(BEASTS[herd.kind].elbow);
      }
      for (const mob of mobs) expect(Math.hypot(mob.x - x, mob.z - z)).toBeGreaterThan(150);
    }
  });

  it('has cows and sheep on farmland behind a fence', () => {
    if (ground.biome.name !== 'countryside') return;
    for (const { at } of herds) expect([...plan.fences, ...plan.walls].some((f) => f.from < at && f.to > at)).toBe(true);
  });

  it('plants nothing where they stand, and is the same every time', () => {
    const pads = createPads(herds);
    for (const { x, z } of animals) expect(pads(x, z, 1)).toBe(true);
    expect(planned(route).herds).toEqual(herds);
  });
});

it('finds some for most roads through open land', () => {
  expect(planned(plainLap()).herds.length).toBeGreaterThan(2);
  expect(planned(plainLap('outback')).herds.length).toBeGreaterThan(0);
});

describe.each(['cow', 'sheep', 'emu'] satisfies BeastName[])('the body of a %s', (name) => {
  const beast = BEASTS[name];

  it.each([[true, 9000], [false, 3600]] as const)('has no more triangles than it needs (near: %s)', (fine, most) => {
    const geometry = atOnce(growingBeast(beast, fine));
    expect(geometry.index!.count / 3).toBeLessThan(most);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    expect(min.y).toBeGreaterThan(-0.06);
    expect(min.x + max.x).toBeCloseTo(0, 2);
    // Nothing is cut off at the edge of the box it is made in.
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(max[axis]).toBeLessThan(beast.bounds.max[axis] - 0.01);
      expect(min[axis]).toBeGreaterThan(beast.bounds.min[axis] - 0.001);
    }
  });

  it('reaches the grass with its mouth when it feeds, and holds together', () => {
    const out = new Float32Array(BEAST_BONES * 4);
    const moved = (bone: number, [z, y]: readonly [number, number]) => {
      const [c, s, dz, dy] = out.subarray(bone * 4, bone * 4 + 4) as unknown as [number, number, number, number];
      return [z * c - y * s + dz, z * s + y * c + dy] as const;
    };
    const { joints, eye, holds } = beast;
    for (const hold of [holds.feeding, holds.up]) {
      writeHold(beast, hold, [0.1, -0.1, 0.1, -0.1], 0.1, out, 0);
      for (const [a, b, joint] of [[0, 1, joints.neck], [1, 2, joints.throat], [2, 3, joints.head], [0, 4, joints.tail]] as const) {
        const [p, q] = [moved(a, joint), moved(b, joint)];
        expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeLessThan(1e-3);
      }
      const [, height] = moved(3, [eye.z, eye.y]);
      if (hold === holds.feeding) expect(height).toBeLessThan(eye.y * 0.5);
      else expect(height).toBeGreaterThan(eye.y);
    }
  });
});

it('looks up at whoever comes by and goes on feeding afterwards, on the spot', () => {
  const home = { x: 5, z: 7, heading: 1, size: 1, tone: 0.3 };
  const herd = Array.from({ length: 30 }, (_, i) => new Grazer(home, BEASTS.cow, i));
  const wait = (x: number) => {
    for (let t = 0; t < 4; t += 0.05) for (const cow of herd) cow.update(0.05, { x, z: 0 }, () => 3);
    return herd.filter((cow) => cow.watching).length;
  };
  expect(wait(400)).toBe(0);
  expect(wait(10)).toBeGreaterThan(12);
  expect(wait(400)).toBe(0);
  for (const cow of herd) expect([cow.home.x, cow.y, cow.home.z]).toEqual([5, 3, 7]);
});
