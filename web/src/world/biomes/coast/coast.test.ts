import { BufferGeometry, DataTexture, Material, Vector3 } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import cuttlebone from '../../../../../routes/data/cuttlebone-coast.gpx?raw';
import lantern from '../../../../../routes/data/lantern-head.gpx?raw';
import { readGpx } from '../../../net/mockGpx';
import { Route } from '../../../route/route';
import { createGround } from '../../ground';
import { hash2 } from '../../noise';
import { isLow } from '../../plants/species';
import { planRoadside } from '../../roadside/plan';
import { atOnce, inSlices } from '../../slices';
import { mountainPass, plainLap, switchback } from '../../testRoutes';
import type { WorldTextures } from '../../textures';
import { createRocks, shape } from './boulders';
import { createCanopy } from './canopy';
import { plant, turf } from './flora';
import type { CoastLand } from './land';
import { boundsOf, placeRocks } from './rocks';
import { createSea } from './sea';
import { FREEBOARD } from './shore';

const shipped = (gpx: string, id: string) => new Route({ ...readGpx(gpx, id).route, id, biome: 'coast' });
const asCoast = (route: Route) =>
  new Route({
    id: 'c', name: 'c', biome: 'coast', total_distance_m: route.length, is_loop: route.isLoop,
    points: Array.from({ length: Math.floor(route.length / 5) + 1 }, (_, i) => {
      const s = route.sample(Math.min(i * 5, route.length));
      return { distance_m: i * 5, x_m: s.east, y_m: s.north, elevation_m: s.elevation };
    }),
  });

const ROUTES: [string, Route][] = [
  ['Cuttlebone Coast', shipped(cuttlebone, 'cuttlebone-coast')],
  ['Lantern Head', shipped(lantern, 'lantern-head')],
  ['a level lap', plainLap('coast')],
  ['a mountain pass', mountainPass('coast')],
  ['a switchback', asCoast(switchback())],
];
const textures = new Proxy({}, { get: () => new DataTexture() }) as WorldTextures;
const [, lap] = ROUTES[1]!;
const ground = createGround(lap);
const land = ground.land as CoastLand;

afterEach(() => vi.restoreAllMocks());

describe.each(ROUTES)('the sea along %s', (_, route) => {
  const own = createGround(route);
  const { shore } = own.land as CoastLand;
  const samples = Array.from({ length: Math.ceil(route.length / 20) }, (_, i) => route.sample(i * 20)).map((s) => ({ x: s.east, z: -s.north, y: s.elevation }));

  it('stays below the road and the ground beside it', () => {
    // An open road is drawn on past its ends, and may go down there.
    const lowest = Math.min(...samples.map(({ y }) => y));
    expect(shore.level).toBeLessThan(lowest - FREEBOARD + 0.5);
    expect(shore.level).toBeGreaterThan(lowest - FREEBOARD - (route.isLoop ? 0.5 : 8));
    for (const { x, z, y } of samples) {
      expect(y).toBeGreaterThan(shore.level + FREEBOARD - 0.5);
      for (const [dx, dz] of [[7, 0], [-7, 0], [0, 7], [0, -7]] as const) expect(own.height(x + dx, z + dz)).toBeGreaterThan(shore.level + 0.5);
    }
  });

  it('is there, with land on the other side', () => {
    const { bounds: [x0, z0, x1, z1] } = own.land as CoastLand;
    const heights = Array.from({ length: 2500 }, (_, i) => own.height(x0 + hash2(i, 1, 9) * (x1 - x0), z0 + hash2(i, 2, 9) * (z1 - z0)));
    const wet = heights.filter((y) => y < shore.level).length / heights.length;
    expect(wet).toBeGreaterThan(0.15);
    // Around a few hundred metres of road there is only a small island.
    expect(wet).toBeLessThan(route.length < 1000 ? 0.97 : 0.93);
  });

  it('is never far from where the road is low', () => {
    for (const { x, z, y } of samples) {
      if (y < shore.level + 25) expect(shore.strip(x, z)).toBeLessThan(420);
    }
  });
});

describe('the shore', () => {
  it('has both beaches and rock', () => {
    const rocky: number[] = [];
    for (let i = 0; i < 20_000; i++) {
      const [x, z] = [hash2(i, 1, 3) * 3000 - 1500, hash2(i, 2, 3) * 3000 - 1500];
      if (Math.abs(land.shore.inland(x, z)) < 15) rocky.push(land.shore.rocky(x, z));
    }
    expect(rocky.length).toBeGreaterThan(50);
    expect(rocky.filter((r) => r < 0.3).length / rocky.length).toBeGreaterThan(0.1);
    expect(rocky.filter((r) => r > 0.7).length / rocky.length).toBeGreaterThan(0.1);
  });

  it('gives the same answers in whatever order it is asked', () => {
    const again = createGround(shipped(lantern, 'lantern-head')).land as CoastLand;
    const places = Array.from({ length: 400 }, (_, i) => [hash2(i, 1, 4) * 3000 - 1500, hash2(i, 2, 4) * 3000 - 1500] as const);
    const read = (of: CoastLand, [x, z]: readonly [number, number]) => [of.shore.inland(x, z), of.shore.rocky(x, z), of.sand(x, z), of.height(x, z, 40, 100)];
    const forwards = places.map((p) => read(land, p));
    const backwards = [...places].reverse().map((p) => read(again, p)).reverse();
    expect(backwards).toEqual(forwards);
  });

  it('has islands well clear of it', () => {
    expect(land.shore.islands.length).toBeGreaterThan(3);
    for (const { x, z } of land.shore.islands) expect(land.shore.landward(x, z)).toBeLessThan(-100);
  });
});

describe('the granite', () => {
  const rocks = atOnce(placeRocks(ground, land, land.bounds));

  it('keeps off the road, is the same every time, and stands in the water too', () => {
    expect(atOnce(placeRocks(ground, land, land.bounds))).toEqual(rocks);
    for (const { x, z, long, wide } of rocks) {
      expect(Math.min(ground.roadDistance(x, z), 119)).toBeGreaterThan(Math.min(Math.max(long, wide), 110) + 5);
    }
    const standing = rocks.filter((r) => r.kind === 'boulder' && ground.height(r.x, r.z) < land.shore.level - 0.5 && r.y + r.tall > land.shore.level);
    expect(standing.length).toBeGreaterThan(20);
  });

  it('is a skin without holes above the ground, facing outwards', () => {
    for (const kind of ['boulder', 'whaleback', 'islet'] as const) {
      const body = shape(rocks.find((rock) => rock.kind === kind)!);
      expect(body.position.every(Number.isFinite)).toBe(true);
      const open = new Map<number, number>();
      for (let f = 0; f < body.index.length; f++) {
        const [a, b] = [body.index[f]!, body.index[f % 3 === 2 ? f - 2 : f + 1]!];
        const side = Math.min(a, b) * 2 ** 26 + Math.max(a, b);
        if (!open.delete(side)) open.set(side, a);
      }
      const heights = Array.from({ length: body.position.length / 3 }, (_, v) => body.position[v * 3 + 1]!);
      const middle = (Math.min(...heights) + Math.max(...heights)) / 2;
      expect(open.size).toBeGreaterThan(0);
      for (const v of open.values()) expect(heights[v]).toBeLessThan(middle);
      const outwards = heights.filter((_, v) => body.position[v * 3]! * body.normal[v * 4]! + body.position[v * 3 + 2]! * body.normal[v * 4 + 2]! + body.normal[v * 4 + 1]! * 2 > 0);
      expect(outwards.length / heights.length).toBeGreaterThan(0.9);
    }
  });

  it('leaves nothing behind when it is given up halfway', async () => {
    const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
    const drop = vi.spyOn(Material.prototype, 'dispose');
    let made = 0;
    vi.spyOn(BufferGeometry.prototype, 'computeBoundingSphere').mockImplementation(() => void made++);
    const work = inSlices(createRocks(ground, textures, boundsOf([{ x: 0, z: 0 }], 1500)), async () => {
      if (made === 2) throw new Error('given up');
    });
    await expect(work).rejects.toThrow('given up');
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(drop).toHaveBeenCalledTimes(2);
  });
});

describe('the heath', () => {
  const spots = Array.from({ length: 5000 }, (_, i) => ({ x: hash2(i, 1, 1) * 2400 - 1200, z: hash2(i, 2, 1) * 2400 - 1200, i }));
  const grown = spots.flatMap(({ x, z, i }) => {
    const y = ground.height(x, z);
    const wood = ground.wood(x, z, y, 1);
    const found = plant({ x, y, z, wood, zone: 0, spacing: 4.4, ground, flatness: 1, farmed: 0, random: (salt) => hash2(i, salt, 77) });
    return [{ x, z, y, wood, found }];
  });

  it('closes where it is dense, with hardly a tree in it', () => {
    const dense = grown.filter(({ wood, x, z }) => wood > 0.85 && ground.roadDistance(x, z) > 20);
    expect(dense.length).toBeGreaterThan(200);
    expect(dense.filter(({ found }) => found).length / dense.length).toBeGreaterThan(0.9);
    const trees = grown.filter(({ found }) => found && !isLow(found.species));
    expect(trees.length / grown.length).toBeLessThan(0.02);
  });

  it('never grows in the sea or on open sand', () => {
    for (const { x, z, y, found } of grown) {
      // Beside the road the ground isn't sand, whatever lies around it.
      const open = land.sand(x, z) === 1 && ground.roadDistance(x, z) > 15;
      if (y < land.shore.level || open) expect(found && isLow(found.species)).toBeFalsy();
    }
  });

  it('comes up to the verge, wherever there is soil', () => {
    const beside = grown.filter(({ x, z, y }) => {
      const road = ground.roadDistance(x, z);
      return road > 9 && road < 13 && land.sand(x, z) < 0.2 && land.slab(x, z, y, 1) < 0.2;
    });
    expect(beside.length).toBeGreaterThan(5);
    expect(beside.filter(({ found }) => found).length / beside.length).toBeGreaterThan(0.6);
  });

  it('has grass by the road and next to none on the beach', () => {
    for (const { x, z, y } of grown) {
      const { share } = turf(ground, x, y, z);
      expect(share).toBeGreaterThanOrEqual(0);
      if (land.sand(x, z) > 0.98 && ground.roadDistance(x, z) > 20) expect(share).toBeLessThan(0.1);
    }
  });
});

it('has a canopy of many crowns that repeats without a seam', () => {
  const canopy = createCanopy();
  const { data, width, height } = canopy.image as { data: Uint8Array; width: number; height: number };
  const at = (i: number, j: number, c: number) => data[(j * width + i) * 4 + c]!;
  const tones = new Set(Array.from({ length: width }, (_, i) => at(i, 40, 3)));
  expect(tones.size).toBeGreaterThan(12);
  let [across, within] = [0, 0];
  for (let j = 0; j < height; j++) {
    across += Math.abs(at(0, j, 2) - at(width - 1, j, 2)) / height;
    within += Math.abs(at(100, j, 2) - at(99, j, 2)) / height;
  }
  expect(across).toBeLessThan(within * 2);
});

it('draws a sea that ends below the eye, and lets go of all of it', () => {
  const sea = createSea(textures, 12, { haze: 0.00003 });
  sea.update(new Vector3(100, 60, -40));
  const ring = sea.object as unknown as { geometry: BufferGeometry; position: Vector3 };
  expect([ring.position.x, ring.position.z]).toEqual([100, -40]);
  const { array } = ring.geometry.getAttribute('position');
  const heights = Array.from({ length: array.length / 3 }, (_, v) => array[v * 3 + 1]!);
  expect(Math.max(...heights)).toBeLessThan(60);
  expect(Math.max(...heights)).toBeGreaterThan(12);
  const drop = vi.spyOn(Material.prototype, 'dispose');
  sea.dispose();
  expect(drop).toHaveBeenCalledTimes(2);
});

it('plans the roadside the same every time, with nothing on the road, in the sea or fenced in', () => {
  const plan = planRoadside(lap, ground);
  const again = shipped(lantern, 'lantern-head');
  expect(planRoadside(again, createGround(again))).toEqual(plan);
  expect(plan.fences.length + plan.walls.length).toBe(0);
  expect(plan.buildings.map(({ kind }) => kind)).toEqual(['lighthouse']);
  expect(plan.rails.length).toBeGreaterThan(0);
  expect(plan.rocks.length).toBeGreaterThan(5);
  for (const rock of plan.rocks) {
    expect(ground.roadDistance(rock.x, rock.z)).toBeGreaterThan(ground.biome.road.halfWidth + 1 + rock.size);
    expect(rock.y).toBeGreaterThan(land.shore.level);
  }
});
