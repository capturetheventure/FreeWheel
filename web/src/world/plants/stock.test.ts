import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { BIOMES } from '../biomes';
import type { Biome } from '../biomes/biome';
import { createGround } from '../ground';
import { createObstacles, planRoadside } from '../roadside/plan';
import { mountainPass, plainLap } from '../testRoutes';
import { CELL, plantCell } from './placement';
import { LARGEST, portraitPixels, portraitSize, VIEWS } from './portraits';
import { SPECIES } from './species';
import { growTree, recipes } from './treeModels';

describe.each(Object.values(BIOMES).map((biome): [string, Biome] => [biome.name, biome]))('plants of the %s', (name, { flora }) => {
  it('are known and named once each', () => {
    expect(new Set(flora.species).size).toBe(flora.species.length);
    for (const species of flora.species) expect(SPECIES[species]).toBeDefined();
  });

  it('fit into a sheet that every GPU can hold, in full detail', () => {
    expect(portraitPixels(flora.species.length)).toBe(384);
    expect(flora.species.length * 384).toBeLessThanOrEqual(LARGEST);
  });

  it('are all that is planted', () => {
    const biome = name as Biome['name'];
    const routes = [plainLap(biome), mountainPass(biome), ...(biome === 'countryside' ? [new Route(createDemoRoute())] : [])];
    const strangers = new Set<number>();
    for (const route of routes) {
      const ground = createGround(route);
      const plan = planRoadside(route, ground);
      const obstacles = createObstacles(plan);
      const surface = (x: number, z: number, out: { y: number; flatness: number }) => {
        out.y = ground.height(x, z);
        out.flatness = 1;
        return true;
      };
      const planted = [...plan.avenues];
      for (let d = 0; d < route.length; d += 900) {
        const { east, north } = route.sample(d);
        // Beside the road, and further away, where other things grow.
        for (const away of [0, 3, 8]) {
          const cell = plantCell(ground, obstacles, surface, Math.floor(east / CELL) + away, Math.floor(-north / CELL));
          planted.push(...cell!);
        }
      }
      expect(planted.length).toBeGreaterThan(0);
      for (const { species } of planted) if (!flora.species.includes(species)) strangers.add(species);
    }
    expect([...strangers].map((i) => SPECIES[i])).toEqual([]);
  });
});

it('keeps a sheet within the limit however many species there are', () => {
  for (let count = 1; count < 40; count++) {
    const pixels = portraitPixels(count);
    expect(pixels).toBeGreaterThan(0);
    expect(Math.max(pixels * count, pixels * VIEWS)).toBeLessThanOrEqual(LARGEST);
  }
});

it('can grow every species', () => {
  expect(recipes()).toHaveLength(SPECIES.length);
  for (const species of SPECIES.keys()) {
    const model = growTree(species);
    const { width, height } = portraitSize(model);
    expect(Math.min(width, height, model.near.getAttribute('position').count)).toBeGreaterThan(0);
  }
});
