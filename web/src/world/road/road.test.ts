import { BufferGeometry, Material, type DataTexture, type Mesh } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { BIOMES } from '../biomes';
import { ROAD_HALF_WIDTH } from '../dimensions';
import { mountainPass } from '../testRoutes';
import type { WorldTextures } from '../textures';
import { atOnce, inSlices } from '../slices';
import { createRoad } from '.';
import { CELL, CHIPPED_CELLS, isChipped, packPlan, PLAN_LANES, planRoad } from './plan';
import { roadEdge, roadHeight, vergeHeight } from './shape';
import { crackField, CRACKS_REACH, crushedStone } from './textures';

const loop = new Route(createDemoRoute());

describe('road plan', () => {
  const plan = planRoad(4000, BIOMES.countryside.road);

  it('changes age only at seams, and clearly', () => {
    plan.forEach((cell, i) => {
      const before = plan[i - 1];
      if (!before) return;
      if (cell.seam) expect(Math.abs(cell.age - before.age)).toBeGreaterThan(0.15);
      else expect([cell.age, cell.shift]).toEqual([before.age, before.shift]);
    });
    const sections = plan.filter((cell) => cell.seam).length;
    expect((plan.length * CELL) / sections).toBeGreaterThan(60);
    expect((plan.length * CELL) / sections).toBeLessThan(190);
  });

  it('keeps repairs inside their cell and lane', () => {
    let patches = 0;
    let covers = 0;
    for (const { lanes } of plan) {
      for (const lane of lanes) {
        if (lane.repair === 'none') continue;
        if (lane.repair === 'patch') patches++;
        else covers++;
        expect(lane.from).toBeGreaterThan(0.1);
        expect(lane.to).toBeLessThan(CELL - 0.1);
        expect(lane.to).toBeGreaterThan(lane.from + 0.4);
        if (lane.inner >= 0) expect(lane.outer).toBeLessThan(ROAD_HALF_WIDTH - 0.3);
        // Nobody rides over a drain cover.
        if (lane.repair === 'cover') expect(lane.inner > 1.8 || lane.outer < 1.6).toBe(true);
      }
    }
    expect(patches / plan.length).toBeGreaterThan(0.15);
    expect(covers).toBeGreaterThan(30);
  });

  it('arrives in the table where the shader looks', () => {
    const { data, width, height } = packPlan(plan);
    expect(data.length).toBe(width * height * 4);
    const cell = plan.findIndex(({ lanes }) => lanes[1].repair === 'cover');
    const lane = cell * 2 + 1;
    const at = (Math.floor(lane / PLAN_LANES) * width + (lane % PLAN_LANES) * 2) * 4;
    expect(data[at]).toBeCloseTo(plan[cell]!.lanes[1].from);
    expect(data[at + 4]).toBeCloseTo(plan[cell]!.age);
    expect(Math.floor((data[at + 6]! + 1) / 4)).toBe(2);
  });
});

describe('road surface', () => {
  it('is highest in the middle and at the route\'s height where people ride', () => {
    for (let d = 0; d < loop.length; d += 7) {
      expect(Math.abs(roadHeight(loop, d, 1.7))).toBeLessThan(0.015);
      expect(roadHeight(loop, d, 0)).toBeGreaterThan(roadHeight(loop, d, 3.2));
    }
  });

  it('is gentle enough to ride, and closes on a loop', () => {
    for (let d = 0; d < loop.length; d++) {
      const step = roadHeight(loop, d + 1, 1.7) - roadHeight(loop, d, 1.7);
      expect(Math.abs(step)).toBeLessThan(0.008);
    }
    expect(roadHeight(loop, loop.length + 30, 1)).toBeCloseTo(roadHeight(loop, 30, 1), 9);
  });

  it('ends a little above the shoulder', () => {
    for (let d = 0; d < 500; d += 3) {
      const edge = roadEdge(d, 1, ROAD_HALF_WIDTH);
      expect(Math.abs(edge - ROAD_HALF_WIDTH)).toBeLessThan(0.15);
      const lip = roadHeight(loop, d, edge) - vergeHeight(ROAD_HALF_WIDTH + 0.02, ROAD_HALF_WIDTH);
      expect(lip).toBeGreaterThan(0.01);
      expect(lip).toBeLessThan(0.06);
    }
  });
});

describe.each([['loop', loop], ['alpine pass', mountainPass('alpine')]])('road mesh of a %s', (_name, route) => {
  // The shader graph only looks textures up; none are needed to build the mesh.
  const textures = new Proxy({}, { get: () => ({ image: {}, isTexture: true }) as unknown as DataTexture });
  const road = atOnce(createRoad(route, textures as WorldTextures, BIOMES[route.biome], 1300, 0));
  const asphalt = road.object.children.filter((_, i) => i % 2 === 0) as Mesh[];

  it('joins without a gap or a crease from mesh to mesh', () => {
    const ends = asphalt.map((mesh) => {
      const position = mesh.geometry.getAttribute('position');
      const normal = mesh.geometry.getAttribute('normal');
      const columns = 11;
      const read = (i: number) => [
        position.getX(i) + mesh.position.x, position.getY(i) + mesh.position.y, position.getZ(i) + mesh.position.z,
        normal.getX(i), normal.getY(i), normal.getZ(i),
      ];
      return { first: read(5), last: read(position.count - columns + 5) };
    });
    ends.forEach(({ first }, i) => {
      const before = ends[i - 1]?.last ?? (route.isLoop ? ends.at(-1)!.last : null);
      before?.forEach((value, k) => expect(value).toBeCloseTo(first[k]!, 2));
    });
  });

  it('faces up everywhere', () => {
    for (const child of road.object.children) {
      const normal = (child as Mesh).geometry.getAttribute('normal');
      for (let i = 0; i < normal.count; i++) expect(normal.getY(i)).toBeGreaterThan(0.8);
    }
  });
});

it('leaves nothing behind when the road is given up halfway', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  const drop = vi.spyOn(Material.prototype, 'dispose');
  const textures = new Proxy({}, { get: () => ({ image: {}, isTexture: true }) }) as WorldTextures;
  let pauses = 0;
  const work = inSlices(createRoad(loop, textures, BIOMES.countryside, 1300, 0), async () => {
    if (++pauses === 3) throw new Error('given up');
  });
  await expect(work).rejects.toThrow('given up');
  expect(dispose).toHaveBeenCalledTimes(4);
  expect(drop).toHaveBeenCalledTimes(2);
  vi.restoreAllMocks();
});

it('has chip seal in long stretches, and only where the ground is bare earth', () => {
  const cells = Array.from({ length: 200 * CHIPPED_CELLS }, (_, i) => isChipped(i, BIOMES.outback.road));
  const share = cells.filter(Boolean).length / cells.length;
  expect(share).toBeGreaterThan(0.35);
  expect(share).toBeLessThan(0.55);
  cells.forEach((chipped, i) => {
    if (i % CHIPPED_CELLS !== 0) expect(chipped).toBe(cells[i - 1]);
  });
  expect(isChipped(0, BIOMES.countryside.road)).toBe(false);
});

it('sounds the same on every lap', () => {
  const road = atOnce(createRoad(loop, {} as WorldTextures, BIOMES.outback, 0, 0));
  const lap = (n: number) => Array.from({ length: 200 }, (_, i) => road.isChipped((n + i / 200) * loop.length));
  expect(new Set(lap(0)).size).toBe(2);
  expect(lap(1)).toEqual(lap(0));
  expect(lap(3)).toEqual(lap(0));
});

describe('stone and cracks', () => {
  it('covers most of the binder and still leaves grooves', () => {
    const { top } = atOnce(crushedStone(256, { radius: [4.8, 1.3], cover: 1.05, relief: 1.5, seed: 1 }));
    const share = (test: (t: number) => boolean) => top.filter(test).length / top.length;
    expect(share((t) => t < 0.25)).toBeGreaterThan(0.2);
    expect(share((t) => t > 0.4)).toBeGreaterThan(0.15);
  });

  it('knows how far away a crack is, across the edge of the texture too', () => {
    const size = 128;
    const data = atOnce(crackField(size));
    const texel = (8 / size / CRACKS_REACH) * 255;
    let zero = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const here = data[(y * size + x) * 4]!;
        const right = data[(y * size + ((x + 1) % size)) * 4]!;
        // A distance changes no faster than one moves; the wiggles add a little.
        expect(Math.abs(here - right)).toBeLessThan(texel * 1.9);
        if (here < texel / 2) zero++;
      }
    }
    expect(zero).toBeGreaterThan(size);
  });
});
