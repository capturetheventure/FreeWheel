import { describe, expect, it } from 'vitest';
import cuttlebone from '../../../../routes/data/cuttlebone-coast.gpx?raw';
import ember from '../../../../routes/data/ember-dome.gpx?raw';
import lantern from '../../../../routes/data/lantern-head.gpx?raw';
import saltbush from '../../../../routes/data/saltbush-straight.gpx?raw';
import { readGpx } from '../../net/mockGpx';
import { Route } from '../../route/route';
import type { CoastLand } from '../biomes/coast/land';
import { placeRocks } from '../biomes/coast/rocks';
import type { OutbackLand } from '../biomes/outback/land';
import { createGround, REACH } from '../ground';
import { CELL, plantCell } from '../plants/placement';
import { IN_THE_WAY, isLow } from '../plants/species';
import { growTree } from '../plants/treeModels';
import { createObstacles, planRoadside } from '../roadside/plan';
import { atOnce } from '../slices';
import { mountainPass, plainLap } from '../testRoutes';
import { createPads, KEEP_OFF, planMobs, TRACK_STEP } from './mobs';

const shipped = (gpx: string, id: string, biome: 'outback' | 'coast') => new Route({ ...readGpx(gpx, id).route, id, biome });

const ROUTES: [string, Route, number][] = [
  ['Ember Dome', shipped(ember, 'ember-dome', 'outback'), 4],
  ['Saltbush Straight', shipped(saltbush, 'saltbush-straight', 'outback'), 4],
  ['Cuttlebone Coast', shipped(cuttlebone, 'cuttlebone-coast', 'coast'), 4],
  ['Lantern Head', shipped(lantern, 'lantern-head', 'coast'), 2],
  ['a level lap in the outback', plainLap('outback'), 2],
  ['a level lap on the coast', plainLap('coast'), 1],
  ['a mountain pass on the coast', mountainPass('coast'), 0],
];

describe.each(ROUTES)('kangaroos along %s', (_, route, least) => {
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const obstacles = createObstacles(plan);
  const mobs = atOnce(planMobs(route, ground, obstacles));
  const roos = mobs.flatMap((mob) => mob.roos);
  /** Every place that any of them ever is at. */
  const steps = roos.flatMap(({ track }) => Array.from({ length: track.length / 2 }, (_, i) => [track[i * 2]!, track[i * 2 + 1]!] as const));

  it('are there, in groups, and the same every time', () => {
    expect(mobs.length).toBeGreaterThanOrEqual(least);
    for (const { roos } of mobs) {
      expect(roos.length).toBeGreaterThanOrEqual(2);
      expect(roos.length).toBeLessThanOrEqual(6);
    }
    expect(atOnce(planMobs(route, ground, obstacles))).toEqual(mobs);
    for (let i = 1; i < mobs.length; i++) expect(mobs[i]!.at - mobs[i - 1]!.at).toBeGreaterThanOrEqual(1000);
  });

  it('have room to themselves, and a way out that is long enough and has no gaps', () => {
    for (const { roos } of mobs) {
      for (const a of roos) {
        for (const b of roos) if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(2);
        expect(a.track.length / 2).toBeGreaterThan(30);
        expect([a.track[0], a.track[1]]).toEqual([a.x, a.z]);
        for (let i = 2; i < a.track.length; i += 2) {
          expect(Math.hypot(a.track[i]! - a.track[i - 2]!, a.track[i + 1]! - a.track[i - 1]!)).toBeLessThan(TRACK_STEP + 0.01);
        }
      }
    }
  });

  it('never come near a road, and only ever get further from it', () => {
    for (const { track } of roos) {
      let before = 0;
      for (let i = 0; i < track.length; i += 2) {
        const away = ground.roadDistance(track[i]!, track[i + 1]!);
        expect(away).toBeGreaterThan(KEEP_OFF);
        expect(away).toBeGreaterThan(Math.min(before, REACH) - 0.1);
        before = Math.max(before, away);
      }
      expect(before).toBeGreaterThan(40);
    }
  });

  it('keep out of water and off the rock, whichever way they go', () => {
    if (route.biome === 'coast') {
      const land = ground.land as CoastLand;
      const rocks = atOnce(placeRocks(ground, land, land.bounds));
      for (const [x, z] of steps) {
        const y = ground.height(x, z);
        expect(y).toBeGreaterThan(land.shore.level + 2);
        expect(land.slab(x, z, y, 1)).toBeLessThan(0.25);
        for (const rock of rocks) {
          if (Math.abs(rock.x - x) > 60 || Math.abs(rock.z - z) > 60) continue;
          expect(Math.hypot(rock.x - x, rock.z - z)).toBeGreaterThan(Math.max(rock.long, rock.wide) * 1.1 + 1);
        }
      }
    } else {
      for (const [x, z] of steps) expect((ground.land as OutbackLand).rock(x, z)).toBeLessThan(-14);
    }
  });

  it('keep clear of whatever is built or lies there, of trees and of bushes', () => {
    const onPad = createPads(mobs);
    for (const [x, z] of steps) expect(obstacles.blocked(x, z, 0.5)).toBe(false);
    const cells = new Set(steps.flatMap(([x, z]) => [-8, 0, 8].flatMap((dx) => [-8, 0, 8].map((dz) => `${Math.floor((x + dx) / CELL)},${Math.floor((z + dz) / CELL)}`))));
    const surface = (x: number, z: number, out: { y: number; flatness: number }) => {
      out.y = ground.height(x, z);
      out.flatness = 1;
      return true;
    };
    for (const cell of cells) {
      const [i, j] = cell.split(',').map(Number) as [number, number];
      for (const plant of plantCell(ground, { ...obstacles, onPad }, surface, i, j)!) {
        const reach = IN_THE_WAY[plant.species]! * plant.scale;
        for (const [x, z] of steps) {
          if (Math.abs(x - plant.x) > 8 || Math.abs(z - plant.z) > 8) continue;
          expect(Math.hypot(x - plant.x, z - plant.z)).toBeGreaterThan(reach + 0.5);
        }
      }
    }
  });
});

it('knows how far plants reach', () => {
  for (const biome of ['outback', 'coast'] as const) {
    for (const species of createGround(plainLap(biome)).biome.flora.species) {
      const { radius, underside } = growTree(species);
      expect(IN_THE_WAY[species]).toBeDefined();
      if (isLow(species) || underside < 1.8) expect(IN_THE_WAY[species]!, String(species)).toBeGreaterThan(radius * 0.85);
    }
  }
});
