import { BufferGeometry, DataTexture, Material, type Mesh } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createGround } from '../../ground';
import { hash2 } from '../../noise';
import { isLow, SPECIES } from '../../plants/species';
import { planRoadside } from '../../roadside/plan';
import { atOnce, inSlices } from '../../slices';
import { mountainPass, plainLap } from '../../testRoutes';
import type { WorldTextures } from '../../textures';
import { createDomes, footOf, shape } from './domes';
import { plant, turf } from './flora';
import { FROM_ROAD, insideOf, placeFormations, Surroundings } from './formations';
import { creek, grassy, type OutbackLand } from './land';
import { MOUND } from './roadside';

const route = plainLap('outback');
const ground = createGround(route);
const land = ground.land as OutbackLand;
const near = land.domes.filter((dome) => !dome.range);
const textures = new Proxy({}, { get: () => new DataTexture() }) as WorldTextures;

describe('formations', () => {
  it.each([['a lap on the plain', plainLap], ['a mountain pass', mountainPass]])('stand clear of the road on %s', (_, make) => {
    const road = make('outback');
    const domes = placeFormations(road);
    expect(domes.length).toBeGreaterThan(3);
    for (const dome of domes) {
      for (let d = 0; d < road.length; d += 20) {
        const s = road.sample(d);
        expect(insideOf(dome, s.east, -s.north)).toBeLessThan(-FROM_ROAD * 0.6);
      }
    }
  });

  it('put one great dome in the middle of a road that goes round', () => {
    const [great] = near;
    expect(Math.hypot(great!.x, great!.z)).toBeLessThan(300);
    expect(great!.tall).toBeGreaterThan(200);
  });

  it('have low ranges far away', () => {
    const ranges = land.domes.filter((dome) => dome.range);
    expect(ranges.length).toBeGreaterThan(3);
    for (const { x, z, tall } of ranges) {
      expect(Math.hypot(x, z)).toBeGreaterThan(5000);
      expect(tall).toBeLessThan(200);
    }
  });

  it('are the same every time', () => {
    expect(placeFormations(plainLap('outback'))).toEqual(land.domes);
  });

  it('are found from everywhere, whatever cell a place is in', () => {
    const surroundings = new Surroundings(land.domes, 170);
    for (let i = 0; i < 400; i++) {
      const [x, z] = [hash2(i, 1, 5) * 8000 - 4000, hash2(i, 2, 5) * 8000 - 4000];
      const most = Math.max(...land.domes.map((dome) => insideOf(dome, x, z)));
      const found = surroundings.inside(x, z);
      if (most > -160) expect(found).toBeCloseTo(most, 6);
      else expect(found).toBeLessThan(-160);
    }
  });
});

describe('the rock of a dome', () => {
  const [dome] = near;
  const base = footOf(dome!, ground);
  const skin = atOnce(shape(dome!, base));
  const all = Array.from({ length: skin.position.length / 3 }, (_, v) => v);
  const above = (v: number) => skin.position[v * 3 + 1]! - base;

  it('is the same every time', () => {
    expect(atOnce(shape(dome!, base))).toEqual(skin);
  });

  it('is a closed skin that faces outwards', () => {
    /** Sides that belong to an odd number of faces: only the hole at the bottom may have them. */
    const open = new Map<number, number>();
    for (let f = 0; f < skin.index.length; f++) {
      const a = skin.index[f]!;
      const b = skin.index[f % 3 === 2 ? f - 2 : f + 1]!;
      const side = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
      if (!open.delete(side)) open.set(side, a);
    }
    for (const v of open.values()) expect(above(v)).toBeLessThan(-50);
    let outwards = 0;
    for (const v of all) {
      const [x, z] = [skin.position[v * 3]!, skin.position[v * 3 + 2]!];
      if (skin.normal[v * 4]! * x + skin.normal[v * 4 + 2]! * z + skin.normal[v * 4 + 1]! * 200 > 0) outwards++;
    }
    expect(outwards / all.length).toBeGreaterThan(0.97);
  });

  it('is steep at its sides and rounded at its top', () => {
    const share = (some: number[], test: (up: number) => boolean) =>
      some.filter((v) => test(skin.normal[v * 4 + 1]! / 127)).length / some.length;
    expect(share(all.filter((v) => above(v) > 5 && above(v) < 0.4 * dome!.tall), (up) => up < 0.5)).toBeGreaterThan(0.8);
    expect(share(all.filter((v) => above(v) > 0.93 * dome!.tall), (up) => up > 0.7)).toBeGreaterThan(0.8);
  });

  it('is dark in its furrows and in the clefts between two domes', () => {
    const flank = all.filter((v) => above(v) > 10 && above(v) < 0.7 * dome!.tall).map((v) => skin.relief[v * 4]!);
    expect(Math.min(...flank)).toBeLessThan(110);
    expect(Math.max(...flank)).toBeGreaterThan(230);
    const neighbour = { ...dome!, x: dome!.x + dome!.long * 1.6 };
    const crowded = atOnce(shape(dome!, base, [neighbour]));
    const sum = (relief: Uint8Array) => all.reduce((total, v) => total + relief[v * 4]!, 0);
    expect(sum(crowded.relief)).toBeLessThan(sum(skin.relief) * 0.97);
  });
});

it('has rock that nowhere ends above the ground', () => {
  const { object, dispose } = atOnce(createDomes(ground, land.domes, textures));
  let checked = 0;
  for (const mesh of object.children as Mesh[]) {
    if (!mesh.receiveShadow) continue;
    const { array } = mesh.geometry.getAttribute('position');
    const lowest = Math.min(...Array.from({ length: array.length / 3 }, (_, v) => array[v * 3 + 1]!));
    for (let v = 0; v < array.length / 3; v++) {
      if (array[v * 3 + 1]! > lowest + 1) continue;
      expect(lowest).toBeLessThan(ground.height(array[v * 3]! + mesh.position.x, array[v * 3 + 2]! + mesh.position.z) - 30);
      checked++;
    }
  }
  dispose();
  expect(checked).toBeGreaterThan(1000);
}, 30_000);

it('leaves nothing behind when the domes are given up halfway', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  const drop = vi.spyOn(Material.prototype, 'dispose');
  let made = 0;
  const indexed = vi.spyOn(BufferGeometry.prototype, 'setIndex').mockImplementation(function (this: BufferGeometry) {
    made++;
    return this;
  });
  const work = inSlices(createDomes(ground, land.domes, textures), async () => {
    if (made === 2) throw new Error('given up');
  });
  await expect(work).rejects.toThrow('given up');
  expect(indexed).toHaveBeenCalledTimes(2);
  expect(drop).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(2);
  vi.restoreAllMocks();
});

describe('the plain', () => {
  const places = Array.from({ length: 6000 }, (_, i) => ({ x: hash2(i, 1, 1) * 9000 - 4500, z: hash2(i, 2, 1) * 9000 - 4500, i }));
  const grown = (zone: 0 | 1 | 2, spacing: number, among = places) =>
    among.flatMap(({ x, z, i }) => {
      const y = ground.height(x, z);
      const found = plant({
        x, y, z, wood: ground.wood(x, z, y, 1), zone, spacing, ground, flatness: 1, farmed: 0, random: (salt) => hash2(i, salt, 77),
      });
      return found ? [found] : [];
    });

  it('is flat as far as one can see', () => {
    const heights = places.map(({ x, z }) => ground.height(x, z));
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(45);
  });

  it('has single trees with bare ground between them, never a wood', () => {
    for (const [zone, spacing] of [[0, 7.2], [1, 11.5], [2, 19]] as const) {
      const open = places.filter(({ x, z }) => creek(x, z) === 0 && ground.wood(x, z, 0, 1) < 0.1);
      const trees = grown(zone, spacing, open).filter(({ species }) => !isLow(species));
      const perHectare = (trees.length / open.length) * (10_000 / spacing ** 2);
      expect(perHectare).toBeGreaterThan(1.5);
      expect(perHectare).toBeLessThan(12);
    }
  });

  it('has more trees along its creeks', () => {
    const wet = places.filter(({ x, z }) => creek(x, z) > 0.8 && land.rock(x, z) < -10);
    const dry = places.filter(({ x, z }) => creek(x, z) === 0 && land.rock(x, z) < -10);
    const share = (among: typeof places) => grown(0, 7.2, among).filter(({ species }) => !isLow(species)).length / among.length;
    expect(wet.length).toBeGreaterThan(40);
    expect(share(wet)).toBeGreaterThan(3 * share(dry));
  });

  it('grows all of its plants, and none on the rock', () => {
    const found = new Set(grown(0, 7.2).map(({ species }) => species));
    expect([...found].sort((a, b) => a - b)).toEqual([...ground.biome.flora.species]);
    expect([...found].map((i) => SPECIES[i])).toContain('spinifex');
    const { x, z } = near[0]!;
    expect(plant({ x, y: 0, z, wood: 0, zone: 0, spacing: 7.2, ground, flatness: 1, farmed: 0, random: () => 0 })).toBeNull();
  });

  it('has grass in patches, and bare earth between them', () => {
    const cover = places.map(({ x, z }) => grassy(x, z));
    const share = (test: (g: number) => boolean) => cover.filter(test).length / cover.length;
    expect(share((g) => g < 0.1)).toBeGreaterThan(0.15);
    expect(share((g) => g > 0.6)).toBeGreaterThan(0.1);
    for (const { x, z } of places.slice(0, 300)) expect(turf(ground, x, 0, z).share).toBeLessThan(1);
  });
});

it('plans the roadside the same every time, with nothing on the road and no fences', () => {
  const plan = planRoadside(route, ground);
  expect(planRoadside(plainLap('outback'), createGround(plainLap('outback')))).toEqual(plan);
  expect(plan.fences.length + plan.walls.length).toBe(0);
  expect(plan.buildings.map(({ kind }) => kind)).toEqual(['roadhouse']);
  expect(plan.signs.some(({ kind }) => kind === 'kangaroo')).toBe(true);
  expect(plan.rocks.some(({ shape: kind }) => kind === MOUND)).toBe(true);
  for (const rock of plan.rocks) {
    expect(ground.roadDistance(rock.x, rock.z)).toBeGreaterThan(ground.biome.road.halfWidth + 1 + rock.size);
  }
});
