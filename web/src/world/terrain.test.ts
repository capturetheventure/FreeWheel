import { BufferAttribute, BufferGeometry, Mesh, MeshBasicNodeMaterial, Raycaster, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { Route } from '../route/route';
import { createGround } from './ground';
import { atOnce } from './slices';
import { createTerrain, interpolate, joinGeometries } from './terrain';
import { TILE_CELLS } from './terrainTiles';

const SIDE = TILE_CELLS + 1;

describe('surface heights', () => {
  it('follow the two triangles of a cell', () => {
    const heights = new Float32Array(SIDE * SIDE);
    heights[1] = 2; // one raised corner
    const out = { y: 0, flatness: 0 };
    interpolate(heights, 2, 1, 0, out);
    expect(out.y).toBeCloseTo(1);
    interpolate(heights, 2, 1, 1, out); // on the diagonal
    expect(out.y).toBeCloseTo(1);
    interpolate(heights, 2, 0.5, 1.5, out); // on the diagonal, nearer the low corner
    expect(out.y).toBeCloseTo(0.5);
    interpolate(heights, 2, 1.5, 1.5, out); // the other triangle
    expect(out.y).toBeCloseTo(0.5);
    interpolate(heights, 2, 20, 20, out);
    expect(out).toEqual({ y: 0, flatness: 1 });
  });

  it('are those of the drawn mesh, and unknown where nothing is drawn yet', () => {
    const terrain = createTerrain(createGround(new Route(createDemoRoute())), new MeshBasicNodeMaterial());
    const out = { y: 0, flatness: 0 };
    expect(terrain.surface(0, 0, out)).toBe(false);
    expect(terrain.ready(0, 0)).toBe(false);
    while (!terrain.ready(0, 0)) terrain.update({ riderPosition: new Vector3(0, 240, 0) });
    expect(terrain.surface(40, 0, out)).toBe(true);
    expect(terrain.surface(30_000, 0, out)).toBe(false);

    let checked = 0;
    for (const patch of terrain.object.children) {
      for (const child of patch.children.slice(0, 20)) {
        const mesh = child as Mesh;
        const position = mesh.geometry.getAttribute('position');
        for (const i of [0, 40, 600, 1000]) {
          const x = mesh.position.x + position.getX(i);
          const z = mesh.position.z + position.getZ(i);
          if (!terrain.surface(x, z, out)) continue;
          // At borders the neighbour may be coarser; inside, heights are equal.
          if (position.getX(i) === 0 || position.getZ(i) === 0) continue;
          expect(out.y).toBeCloseTo(position.getY(i), 2);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    terrain.dispose();
    expect(terrain.object.children).toHaveLength(0);
  });
});

describe('land in the distance', () => {
  it('is there from the start, once everywhere, while the detailed is being built', () => {
    const terrain = createTerrain(createGround(new Route(createDemoRoute())), new MeshBasicNodeMaterial());
    const down = new Raycaster();
    const layersAt = (x: number, z: number) => {
      down.set(new Vector3(x, 5000, z), new Vector3(0, -1, 0));
      return down.intersectObjects(terrain.object.children).filter((hit) => hit.object.visible).length;
    };
    const check = () => {
      terrain.object.updateMatrixWorld();
      // Whole squares are chosen, so all the land within reach has to be there. Nothing lies on a border.
      for (const reach of [100, 420, 1100, 2600, 5000, 8900]) {
        for (let k = 0; k < 9; k++) {
          const [x, z] = [reach * Math.cos(k * 0.7) + 0.137, reach * Math.sin(k * 0.7) + 0.271];
          expect(layersAt(x, z), `${reach} m away, direction ${k}`).toBe(1);
        }
      }
    };
    atOnce(terrain.outline(0, 0));
    check();
    const riderPosition = new Vector3(0, 240, 0);
    while (!terrain.ready(0, 0)) terrain.update({ riderPosition });
    check();
    for (let i = 0; i < 25; i++) terrain.update({ riderPosition });
    check();
    terrain.dispose();
    expect(terrain.object.children).toHaveLength(0);
  }, 20_000);
});

describe('joined tiles', () => {
  it('have the triangles of all tiles where they were', () => {
    const tile = (x: number, z: number, height: number) => {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, height, 0, 4, height, 0, 0, height, 4]), 3));
      geometry.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
      geometry.setAttribute('cover', new BufferAttribute(new Uint8Array(12).fill(height), 4, true));
      geometry.setIndex(new BufferAttribute(new Uint16Array([0, 2, 1]), 1));
      const mesh = new Mesh(geometry);
      mesh.position.set(x, 0, z);
      return mesh;
    };
    const steps = joinGeometries([tile(512, 0, 7), tile(576, 64, 9)], 512, 0);
    let step = steps.next();
    while (!step.done) step = steps.next();
    const joined = step.value;
    expect([...joined.getIndex()!.array]).toEqual([0, 2, 1, 3, 5, 4]);
    expect([...joined.getAttribute('position').array].slice(9, 15)).toEqual([64, 9, 64, 68, 9, 64]);
    const cover = joined.getAttribute('cover');
    expect(cover.normalized).toBe(true);
    expect([...cover.array].slice(11, 13)).toEqual([7, 9]);
  });
});
