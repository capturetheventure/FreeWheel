import { BufferAttribute, BufferGeometry, DataTexture, Material, type Mesh } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createGround } from '../../ground';
import { hash2 } from '../../noise';
import { DWARF_PINE, isLow, LARCH, SPRUCE } from '../../plants/species';
import { planRoadside } from '../../roadside/plan';
import { atOnce, inSlices } from '../../slices';
import { mountainPass, straightLines } from '../../testRoutes';
import type { WorldTextures } from '../../textures';
import { carve, MARGIN, middleOf } from './carve';
import { blockOf, createCrags, release } from './crags';
import { plant, turf } from './flora';
import type { AlpineLand } from './land';
import { FROM_ROAD, placeMassifs, Scree, Surroundings } from './massifs';

const route = mountainPass('alpine');
const ground = createGround(route);
const land = ground.land as AlpineLand;

describe('massifs', () => {
  const near = land.massifs.filter((m) => m.coarse === 1);
  const surroundings = new Surroundings(land.massifs, 1000);

  it('stand clear of the road, with sky between them', () => {
    expect(near.length).toBeGreaterThan(2);
    for (let d = 0; d < route.length; d += 20) {
      const s = route.sample(d);
      for (const { path } of land.massifs) {
        for (const p of path) {
          expect(Math.hypot(p.x - s.east, p.z + s.north) - p.half).toBeGreaterThan(FROM_ROAD * 0.75);
        }
      }
    }
    for (const a of near) {
      for (const b of near) {
        if (a === b) continue;
        const gap = Math.min(...a.path.flatMap((p) => b.path.map((q) => Math.hypot(p.x - q.x, p.z - q.z) - p.half - q.half)));
        expect(gap).toBeGreaterThan(0);
      }
    }
  });

  it('are walls that close the valley, not lone towers', () => {
    for (const { path, length } of near) {
      expect(length).toBeGreaterThan(4 * Math.max(...path.map((p) => p.half)));
      expect(Math.max(...path.map((p) => p.tall))).toBeGreaterThan(300);
    }
  });

  it('are the same every time', () => {
    expect(placeMassifs(mountainPass('alpine'))).toEqual(land.massifs);
  });

  it('go with the longest ride to its end, without being many more', () => {
    const line = Array.from({ length: 111 }, (_, i) => [i * 2000, 4000 * Math.sin(i / 7), 300] as [number, number, number]);
    const far = straightLines(line, 'alpine');
    const along = placeMassifs(far);
    expect(along.length).toBeLessThan(90);
    let alone = 0;
    for (let d = 0; d <= far.length; d += 2000) {
      const { east, north } = far.sample(d);
      const nearest = Math.min(...along.flatMap(({ path }) => path.map((p) => Math.hypot(p.x - east, p.z + north))));
      expect(nearest).toBeLessThan(8000);
      if (nearest > 4000) alone++;
    }
    expect(alone).toBeLessThan(12);
  });

  it('stand in scree', () => {
    for (const { path } of land.massifs) {
      const { x, z } = path[path.length >> 1]!;
      expect(surroundings.inside(x, z)).toBeGreaterThan(0);
      expect(ground.scree(x, z, ground.height(x, z))).toBeGreaterThan(0.9);
    }
  });

  it('are found from everywhere, whatever cell a place is in', () => {
    for (let i = 0; i < 400; i++) {
      const x = hash2(i, 1, 5) * 8000 - 4000;
      const z = hash2(i, 2, 5) * 8000 - 4000;
      const here = surroundings.inside(x, z);
      const beside = surroundings.inside(Math.ceil(x / 120) * 120 - 0.01, z);
      const across = surroundings.inside(Math.ceil(x / 120) * 120 + 0.01, z);
      if (here > -900 && beside > -900) expect(Math.abs(beside - across)).toBeLessThan(0.05);
    }
  });

  it('rise out of land that climbs towards them', () => {
    let climbs = 0;
    for (const { path } of near) {
      const p = path[path.length >> 1]!;
      const at = (out: number) => ground.height(p.x + p.nx * (p.half + out), p.z + p.nz * (p.half + out));
      climbs += (at(0) - at(600)) / near.length;
    }
    expect(climbs).toBeGreaterThan(150);
  });
});

describe('ground beside a mountain road', () => {
  // Between legs one above the other it may be steep, but it must not jump.
  it('has no steps between the legs of the hairpins', () => {
    let worst = 0;
    for (let d = 0; d < route.length; d += 74) {
      const s = route.sample(d);
      const at = (across: number) =>
        ground.height(s.east + Math.cos(s.heading) * across, -s.north + Math.sin(s.heading) * across);
      /** The largest rise over a few centimetres between two places, looked for where most of it is. */
      const step = (from: number, low: number, to: number, high: number): number => {
        const rise = Math.abs(high - low);
        // Nothing worth finding, or found.
        if (to - from < 0.05 || rise < 0.5) return rise;
        const middle = (from + to) / 2;
        const half = at(middle);
        return Math.max(step(from, low, middle, half), step(middle, half, to, high));
      };
      let previous = at(-110);
      for (let across = -110; across < 110; across += 0.4) {
        const next = at(across + 0.4);
        worst = Math.max(worst, step(across, previous, across + 0.4, next));
        previous = next;
      }
    }
    expect(worst).toBeLessThan(1);
  });
});

// Carves real rock in workers: seconds on a busy machine.
it('leaves nothing behind when the crags are given up halfway', { timeout: 30_000 }, async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  const drop = vi.spyOn(Material.prototype, 'dispose');
  const textures = new Proxy({}, { get: () => new DataTexture() }) as WorldTextures;
  let made = 0;
  const indexed = vi.spyOn(BufferGeometry.prototype, 'setIndex').mockImplementation(function (this: BufferGeometry) {
    made++;
    return this;
  });
  const setting = { start: 1200, treeline: ground.treeline };
  const work = inSlices(createCrags(ground, land.massifs, textures, ground.biome, setting), async () => {
    if (made === 2) throw new Error('given up');
  });
  await expect(work).rejects.toThrow('given up');
  expect(indexed).toHaveBeenCalledTimes(2);
  expect(drop).toHaveBeenCalledTimes(2);
  expect(dispose.mock.calls.length).toBeGreaterThan(0);
  vi.restoreAllMocks();
});

it('has rock that nowhere ends above the ground', () => {
  const textures = new Proxy({}, { get: () => new DataTexture() }) as WorldTextures;
  const { object, dispose } = atOnce(
    createCrags(ground, [...land.massifs, ...land.bands], textures, ground.biome, { start: 1200, treeline: ground.treeline }),
  );
  // Far away the land is drawn in cells of 64 m.
  const rough = (x: number, z: number) => {
    const [i, j] = [Math.floor(x / 64), Math.floor(z / 64)];
    const [u, v] = [x / 64 - i, z / 64 - j];
    const at = (a: number, b: number) => ground.height((i + a) * 64, (j + b) * 64);
    return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
  };
  let checked = 0;
  for (const mesh of object.children as Mesh[]) {
    if (!mesh.receiveShadow) continue;
    const { array } = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex()!.array;
    /** Sides that belong to an odd number of faces: there the rock would end. */
    const open = new Set<number>();
    /** The lowest rock in each square of the plan. */
    const lowest = new Map<string, number>();
    for (let f = 0; f < index.length; f++) {
      const a = index[f]!;
      const b = index[f % 3 === 2 ? f - 2 : f + 1]!;
      const side = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
      if (!open.delete(side)) open.add(side);
      const square = `${Math.round(array[a * 3]! / 96)},${Math.round(array[a * 3 + 2]! / 96)}`;
      lowest.set(square, Math.min(lowest.get(square) ?? Infinity, array[a * 3 + 1]!));
    }
    expect(open.size).toBe(0);
    for (const square of lowest.keys()) {
      const [i, j] = square.split(',').map(Number) as [number, number];
      // Something may lean out over the next square.
      let y = Infinity;
      for (const di of [-1, 0, 1]) for (const dj of [-1, 0, 1]) y = Math.min(y, lowest.get(`${i + di},${j + dj}`) ?? Infinity);
      const [px, pz] = [i * 96 + mesh.position.x, j * 96 + mesh.position.z];
      expect(y).toBeLessThan(Math.min(ground.height(px, pz), rough(px, pz)) - 25);
      checked++;
    }
  }
  dispose();
  expect(checked).toBeGreaterThan(300);
  // All of it carved one after the other, which takes several workers in the browser.
}, 60_000);

it('keeps the numbers of the rock until the graphics card has all of them', () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(9), 3));
  geometry.setIndex(new BufferAttribute(new Uint32Array([0, 1, 2]), 1));
  geometry.computeBoundingSphere();
  const uploaded = new Set<object>([geometry.index!]);
  const renderer = { backend: uploaded } as never;
  expect(release(renderer, geometry)).toBe(false);
  expect(geometry.index!.array.length).toBe(3);
  uploaded.add(geometry.getAttribute('position'));
  expect(release(renderer, geometry)).toBe(true);
  expect(geometry.index!.array).toEqual(new Uint32Array());
  expect(geometry.index!.count).toBe(3);
  expect(geometry.getAttribute('position').count).toBe(3);
});

it('has bands of rock in the slopes, away from the road', () => {
  expect(land.bands.length).toBeGreaterThan(3);
  for (const { path, length, step } of land.bands) {
    expect(step).toBe(true);
    expect(length).toBeGreaterThan(200);
    for (const { x, z, half } of path) {
      let nearest = Infinity;
      for (let d = 0; d < route.length; d += 20) {
        const s = route.sample(d);
        nearest = Math.min(nearest, Math.hypot(x - s.east, z + s.north));
      }
      expect(nearest - half - MARGIN).toBeGreaterThan(100);
    }
  }
});

describe('the rock of a massif', () => {
  const massif = land.massifs.reduce((a, b) => (b.length < a.length ? b : a));
  const block = atOnce(blockOf(massif, ground));
  const rock = atOnce(carve(block));
  const count = rock.position.length / 3;
  const middle = middleOf(massif);
  const above = (v: number) =>
    rock.position[v * 3 + 1]! - ground.height(rock.position[v * 3]! + middle.x, rock.position[v * 3 + 2]! + middle.z);
  const all = Array.from({ length: count }, (_, v) => v);

  it('is the same every time', () => {
    expect(atOnce(carve(block))).toEqual(rock);
  });

  it('keeps to the outline that the land is made for', () => {
    const outline = new Surroundings([massif], 1000);
    for (const v of all) {
      expect(outline.inside(rock.position[v * 3]! + middle.x, rock.position[v * 3 + 2]! + middle.z)).toBeGreaterThan(-MARGIN - 20);
    }
  });

  it('is steep, but neither upright nor level throughout', () => {
    const walls = all.filter((v) => above(v) > 20).map((v) => rock.normal[v * 4 + 1]! / 127);
    const share = (test: (up: number) => boolean) => walls.filter(test).length / walls.length;
    // Within 3 degrees of a plumb line; ledges and tops; overhangs.
    expect(share((up) => Math.abs(up) < 0.05)).toBeLessThan(0.3);
    expect(share((up) => up > 0.7)).toBeGreaterThan(0.025);
    expect(share((up) => up > 0.7)).toBeLessThan(0.45);
    expect(share((up) => up < -0.1)).toBeGreaterThan(0.01);
  });

  it('is darker in clefts than on crests', () => {
    const sky = (test: (up: number, stands: number) => boolean) => {
      const some = all.filter((v) => above(v) > 20 && test(rock.normal[v * 4 + 1]! / 127, rock.relief[v * 4 + 1]!));
      return some.reduce((sum, v) => sum + rock.relief[v * 4]!, 0) / some.length;
    };
    expect(sky((up, stands) => up > 0.6 && stands > 150)).toBeGreaterThan(1.4 * sky((up, stands) => Math.abs(up) < 0.4 && stands < 90));
  });
});

it('piles scree up under the gullies', () => {
  const loose = new Scree(land.massifs);
  for (const { gullies } of land.massifs) {
    expect(gullies.length).toBeGreaterThan(4);
    for (const g of gullies) expect(loose.height(g.x, g.z, 0)).toBeGreaterThan(0.9 * g.cone);
  }
  expect(loose.height(0, 0, -Infinity)).toBe(0);
});

describe('zones of height', () => {
  const places = Array.from({ length: 1500 }, (_, i) => ({ x: hash2(i, 1, 1) * 6000 - 3000, z: hash2(i, 2, 1) * 6000 - 3000, i }))
    .filter(({ x, z }) => land.scree(x, z, land.treeline - 300, 300) < 0.1);
  const wooded = (above: number, away = 300) => {
    let sum = 0;
    for (const { x, z } of places) sum += land.wood(x, z, land.treeline + above, 1, away);
    return sum / places.length;
  };
  const species = (above: number, wood: number, zone = 2) =>
    places.flatMap(({ x, z, i }) => {
      const found = plant({
        x, z, y: land.treeline + above, wood, zone, ground, random: (salt: number) => hash2(i, salt, 77),
      } as never);
      return found ? [found.species] : [];
    });
  const share = (all: number[], one: number) => all.filter((s) => s === one).length / Math.max(all.length, 1);

  it('go from closed forest to groups of trees to none', () => {
    expect(wooded(-400)).toBeGreaterThan(0.7);
    expect(wooded(-60, 100)).toBeLessThan(wooded(-400, 100) * 0.75);
    expect(wooded(60)).toBe(0);
  });

  it('have spruce below, larch further up', () => {
    expect(share(species(-400, 1), SPRUCE)).toBeGreaterThan(0.8);
    expect(share(species(-60, 1, 0), LARCH)).toBeGreaterThan(0.35);
    expect(share(species(-400, 1, 0), LARCH)).toBeLessThan(0.1);
  });

  it('leave only dwarf pine above the trees, and then nothing', () => {
    expect(species(60, 0).every(isLow)).toBe(true);
    expect(species(600, 0)).toEqual([]);
    expect(species(-100, 0, 1)).toContain(DWARF_PINE);
  });

  it('have shorter grass the higher up', () => {
    const height = (above: number) => turf(ground, 0, land.treeline + above, 0).height;
    expect(height(-300)).toBeGreaterThan(height(0));
    expect(height(0)).toBeGreaterThan(height(200));
  });
});

it('plans the roadside the same every time, with nothing on the road', () => {
  const plan = planRoadside(route, ground);
  expect(planRoadside(mountainPass('alpine'), createGround(mountainPass('alpine')))).toEqual(plan);
  expect(plan.rocks.length).toBeGreaterThan(0);
  for (const rock of plan.rocks) {
    expect(ground.roadDistance(rock.x, rock.z)).toBeGreaterThan(ground.biome.road.halfWidth + 1 + rock.size);
  }
});
