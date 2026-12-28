import { BufferGeometry, Material } from 'three/webgpu';
import { expect, it } from 'vitest';
import type { Plant } from './placement';
import { PlantList } from './trees';

const bush: Plant = { x: 5, y: 1, z: 5, scale: 1, stretch: 1, yaw: 0, tone: 0.5, species: 0 };

it('has something to draw at all times, so that its shaders are made before the ride', () => {
  const list = new PlantList(new BufferGeometry(), new Material(), 4);
  const fill = (plants: Plant[]) => {
    list.begin(0, 0);
    for (const plant of plants) list.add(plant);
    list.end();
    const size = list.mesh.geometry.getAttribute('place').getW(0);
    return { visible: list.mesh.visible, count: list.mesh.geometry.instanceCount, size };
  };
  const standIn = { visible: true, count: 1, size: 0 };
  expect(fill([])).toEqual(standIn);
  // It is filled more than once before the first picture is taken.
  expect(fill([])).toEqual(standIn);
  expect(fill([bush, bush])).toEqual({ visible: true, count: 2, size: 1 });
  expect(fill([])).toEqual(standIn);
});
