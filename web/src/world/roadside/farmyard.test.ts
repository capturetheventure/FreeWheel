import { describe, expect, it } from 'vitest';
import { Color, Vector3 } from 'three/webgpu';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { CLEAR } from '../dimensions';
import { createGround } from '../ground';
import { mountainPass, plainLap, straightLines } from '../testRoutes';
import { addBuilding } from './buildings';
import { CHURCHES } from './church';
import { local, nearTrack, THING_RADIUS, touches } from './farmyard';
import { createObstacles, planRoadside, type Building, type BuildingKind, type ThingKind } from './plan';
import { ShapeBuilder } from './shapes';
import { addThing, addTrack, GARDEN } from './yard';

describe.each([
  ['demo loop', new Route(createDemoRoute())],
  ['plain', plainLap()],
  ['mountain pass', mountainPass()],
])('farms along the %s', (_name, route) => {
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const { halfWidth } = ground.biome.road;

  it('keeps everything off the road, out of buildings and on the ground', () => {
    for (const { x, y, z, heading, kind } of plan.things) {
      expect(ground.roadDistance(x, z)).toBeGreaterThan(halfWidth + THING_RADIUS[kind]);
      expect(Math.abs(y - ground.height(x, z))).toBeLessThan(0.6);
      expect(plan.buildings.some((b) => touches(b, x, z, 0))).toBe(false);
      if (kind !== 'garden') continue;
      for (const u of [-1, 1]) for (const v of [-1, 1]) {
        const corner = local({ x, y, z, heading, at: 0 }, u * GARDEN[0], v * GARDEN[1]);
        expect(ground.roadDistance(...corner)).toBeGreaterThan(CLEAR.fence);
        expect(nearTrack(plan, ...corner, 0)).toBe(false);
      }
    }
  });

  it('leads tracks from the road over the ground at a slope that can be driven', () => {
    const { blocked } = createObstacles(plan);
    for (const { points } of plan.tracks) {
      expect(ground.roadDistance(points[0]!.x, points[0]!.z)).toBeLessThan(halfWidth);
      let before = 0;
      points.forEach((p, i) => {
        const away = ground.roadDistance(p.x, p.z);
        expect(away).toBeGreaterThan(before - 0.35);
        before = away;
        if (away > halfWidth + 2) expect(p.y).toBeCloseTo(ground.height(p.x, p.z), 1);
        const last = points[i - 1];
        if (last) expect(Math.abs(p.y - last.y)).toBeLessThan(0.3 * Math.hypot(p.x - last.x, p.z - last.z) + 0.4);
        expect(blocked(p.x, p.z, 0.3)).toBe(true);
        expect(plan.buildings.some((b) => touches(b, p.x, p.z, 0.3))).toBe(false);
      });
    }
  });

  it('has no fence, post or tree across a track', () => {
    for (const { x, z } of [...plan.posts, ...plan.avenues, ...plan.bales, ...plan.rocks]) expect(nearTrack(plan, x, z, 0)).toBe(false);
    for (const { side, from, to } of [...plan.fences, ...plan.walls]) {
      for (let d = from; d <= to; d += 1) {
        const s = route.sample(d);
        const out = CLEAR.fence * side;
        expect(nearTrack(plan, s.east + Math.cos(s.heading) * out, -s.north + Math.sin(s.heading) * out, 0)).toBe(false);
      }
    }
  });
});

it('builds nothing past the ends of a route, where it would not be drawn', () => {
  for (let length = 4900; length < 5300; length += 40) {
    const route = straightLines([[0, 0, 50], [0, length, 50]]);
    const { buildings, things, tracks } = planRoadside(route, createGround(route));
    for (const { at } of [...buildings, ...things, ...tracks]) {
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(route.length);
    }
  }
});

it('gives farms on a plain a track and something in the yard', () => {
  const route = plainLap();
  const plan = planRoadside(route, createGround(route));
  expect(plan.buildings.filter((b) => b.kind === 'barn').length).toBeGreaterThan(3);
  expect(plan.tracks.length).toBeGreaterThan(5);
  expect(new Set(plan.things.map((t) => t.kind).filter((kind) => kind !== 'lamp')).size).toBe(5);
});

const triangles = (draw: (shapes: ShapeBuilder) => void) => {
  const shapes = new ShapeBuilder(new Vector3());
  draw(shapes);
  const { position, normal } = shapes.build().attributes;
  expect([...position!.array, ...normal!.array].every(Number.isFinite)).toBe(true);
  return shapes.triangles;
};

it('spends no more triangles on a building or a thing than can be seen from the road', () => {
  const most: Partial<Record<BuildingKind, number>> = { house: 900, barn: 400, church: 1500, hut: 800, 'hay barn': 120, shrine: 160, refuge: 2200, roadhouse: 900, lighthouse: 1500 };
  for (const [kind, limit] of Object.entries(most)) {
    for (let i = 0; i < 24; i++) {
      const building: Building = { kind: kind as BuildingKind, tone: i / 24, x: 0, y: 0, z: 0, heading: 1, at: 0 };
      expect(triangles((shapes) => addBuilding(shapes, building, () => 0))).toBeLessThan(limit);
    }
  }
  for (const kind of ['tractor', 'trailer', 'woodpile', 'trough', 'garden', 'lamp'] satisfies ThingKind[]) {
    expect(triangles((shapes) => addThing(shapes, { kind, tone: 0.4, x: 0, y: 0, z: 0, heading: 1, at: 0 }, () => 0))).toBeLessThan(1100);
  }
});

it('builds three kinds of churches', () => {
  const counts = Array.from({ length: 40 }, (_, i) =>
    triangles((shapes) => addBuilding(shapes, { kind: 'church', tone: i / 40, x: 0, y: 0, z: 0, heading: 0, at: 0 }, () => 0)));
  expect(new Set(counts).size).toBeGreaterThanOrEqual(CHURCHES);
});

it('draws a track on the ground and never above the road', () => {
  const route = plainLap();
  const ground = createGround(route);
  const [track] = planRoadside(route, ground).tracks;
  expect(triangles((shapes) => addTrack(shapes, track!, new Color(0x8a7f6d), ground.height))).toBeLessThan(1000);
});
