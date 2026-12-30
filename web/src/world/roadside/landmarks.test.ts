import { describe, expect, it, vi } from 'vitest';
import type { BiomeName } from '../../net/protocol';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { LIGHT_RADIUS } from '../biomes/coast/headlands';
import type { CoastLand } from '../biomes/coast/land';
import { placeRocks } from '../biomes/coast/rocks';
import { creek } from '../biomes/outback/land';
import { createGround, type Ground } from '../ground';
import { atOnce } from '../slices';
import { mountainPass, plainLap, wandering } from '../testRoutes';
import { touches } from './farmyard';
import { LIGHTHOUSE_TALL } from './landmarks';
import { BUILDING_RADIUS, createObstacles, planRoadside, type Building, type BuildingKind } from './plan';
import { stagesOf } from './stages';

const LANDMARK = { alpine: 'refuge', outback: 'roadhouse', coast: 'lighthouse' } as const satisfies Partial<Record<BiomeName, BuildingKind>>;
const TALL = { refuge: 11, roadhouse: 5, lighthouse: LIGHTHOUSE_TALL };

/** Whether somebody on the road sees the top of it over the land. */
function seen(route: Route, ground: Ground, { x, y, z, at }: Building, tall: number): boolean {
  for (let off = -500; off <= 500; off += 20) {
    if (at + off < 0 || at + off > route.length) continue;
    const s = route.sample(at + off);
    const [ex, ey, ez] = [s.east, s.elevation + 1.7, -s.north];
    const free = Array.from({ length: 30 }, (_, i) => (i + 1) / 32).every((t) => ground.height(ex + (x - ex) * t, ez + (z - ez) * t) < ey + (y + tall - ey) * t);
    if (free) return true;
  }
  return false;
}

const routes = (biome: BiomeName) => [
  ['demo loop', new Route({ ...createDemoRoute(), biome })],
  ['plain', plainLap(biome)],
  ['mountain pass', mountainPass(biome)],
] as const;

describe.each(['alpine', 'outback', 'coast'] as const)('the landmark of the %s world', (biome) => {
  const kind = LANDMARK[biome];
  // On a stack of hairpins there is no room for everything.
  it.each(routes(biome).slice(0, 2))('stands beside the %s, on the ground, in sight', (_name, route) => {
    const ground = createGround(route);
    const plan = planRoadside(route, ground);
    const found = plan.buildings.filter((b) => b.kind === kind);
    expect(found).toHaveLength(1);
    expect(seen(route, ground, found[0]!, TALL[kind])).toBe(true);
  });

  it.each(routes(biome))('keeps off the road, steep ground and water: %s', (_name, route) => {
    const ground = createGround(route);
    const plan = planRoadside(route, ground);
    for (const b of plan.buildings.filter((b) => b.kind === kind)) {
      expect(ground.roadDistance(b.x, b.z)).toBeGreaterThan(ground.biome.road.halfWidth + 5 + BUILDING_RADIUS[kind]);
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        const [x, z] = [b.x + Math.cos(a) * BUILDING_RADIUS[kind] * 0.75, b.z + Math.sin(a) * BUILDING_RADIUS[kind] * 0.75];
        const y = ground.height(x, z);
        // Neither buried nor in the air: foundations reach so far down.
        expect(y).toBeLessThan(b.y + 0.7);
        expect(y).toBeGreaterThan(b.y - 3.6);
        if (biome === 'coast') expect(y).toBeGreaterThan((ground.land as CoastLand).shore.level + 1.5);
        if (biome === 'outback') expect(creek(x, z)).toBeLessThan(0.6);
      }
      for (const { x, z } of [...plan.rocks, ...plan.signs, ...plan.posts]) expect(touches(b, x, z, 0)).toBe(false);
      for (const { points } of plan.tracks) for (const p of points) expect(touches(b, p.x, p.z, 0)).toBe(false);
    }
  });
});

it('keeps the boulders on the shore away from the lighthouse', () => {
  const route = plainLap('coast');
  const ground = createGround(route);
  const land = ground.land as CoastLand;
  // Either may come first.
  const rocks = atOnce(placeRocks(ground, land, land.bounds));
  const light = planRoadside(route, ground).buildings.find((b) => b.kind === 'lighthouse')!;
  for (const rock of rocks) expect(Math.hypot(rock.x - light.x, rock.z - light.z)).toBeGreaterThan(LIGHT_RADIUS + Math.max(rock.long, rock.wide));
});

it('builds the refuge near the top of the pass', () => {
  const route = new Route({ ...createDemoRoute(), biome: 'alpine' });
  const { buildings } = planRoadside(route, createGround(route));
  const top = Math.max(...Array.from({ length: Math.floor(route.length / 10) }, (_, i) => route.sample(i * 10).elevation));
  const refuge = buildings.find((b) => b.kind === 'refuge')!;
  expect(top - route.sample(refuge.at).elevation).toBeLessThan(30);
});

it('levels no ground for a refuge that is not built then', () => {
  for (const seed of [38, 78, 133, 255]) {
    const route = wandering(seed * 7919 + 3, 'alpine');
    const ground = createGround(route);
    const levelled = vi.spyOn(ground, 'grade');
    const { buildings } = planRoadside(route, ground);
    if (levelled.mock.calls.length > 0) expect(buildings.some((b) => b.kind === 'refuge')).toBe(true);
  }
});

describe.each(routes('countryside').slice(0, 2))('the village on the %s', (_name, route) => {
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const { halfWidth } = ground.biome.road;

  it('has a church in its middle and houses on both sides of the street', () => {
    expect(plan.pavements).toHaveLength(2);
    const { from, to } = plan.pavements[0]!;
    const inside = plan.buildings.filter((b) => b.at > from && b.at < to && ground.roadDistance(b.x, b.z) < 26);
    const church = inside.find((b) => b.kind === 'church')!;
    const houses = inside.filter((b) => b.kind === 'house');
    expect(houses.length).toBeGreaterThanOrEqual(6);
    expect(houses.some((h) => h.at < church.at) && houses.some((h) => h.at > church.at)).toBe(true);
    const sides = houses.map((h) => {
      const s = route.sample(h.at);
      return Math.sign((h.x - s.east) * Math.cos(s.heading) + (h.z + s.north) * Math.sin(s.heading));
    });
    expect(new Set(sides).size).toBe(2);
  });

  it('leaves the road, the pavement and the walls of its neighbours free', () => {
    const { blocked } = createObstacles(plan);
    for (const { points } of plan.pavements) {
      for (const { x, z } of points) {
        expect(ground.roadDistance(x, z)).toBeGreaterThan(halfWidth + 0.8);
        expect(plan.buildings.some((b) => touches(b, x, z, 1))).toBe(false);
        expect(blocked(x, z, 0)).toBe(true);
      }
    }
    for (const lamp of plan.things.filter((t) => t.kind === 'lamp')) expect(ground.roadDistance(lamp.x, lamp.z)).toBeGreaterThan(halfWidth + 1.2);
    for (const b of plan.buildings) {
      for (const other of plan.buildings) if (other !== b) expect(touches(b, other.x, other.z, 2.5)).toBe(false);
    }
  });
});

it('shares a long route out into parts with a landmark each', () => {
  const route = plainLap();
  expect(stagesOf(route, 14_000)).toHaveLength(1);
  const parts = stagesOf(route, 2000);
  expect(parts).toHaveLength(3);
  parts.forEach(({ from, to }, i) => {
    expect(to).toBeGreaterThan(from);
    if (i > 0) expect(from).toBeCloseTo(parts[i - 1]!.to);
  });
});
