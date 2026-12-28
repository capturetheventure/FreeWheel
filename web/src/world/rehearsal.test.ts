import { Group, Mesh, MeshBasicMaterial } from 'three/webgpu';
import { expect, it } from 'vitest';
import { showOneOfEach } from '.';

it('has one thing of each material and kind of shadow drawn, and only for a while', () => {
  const [stone, wood] = [new MeshBasicMaterial(), new MeshBasicMaterial()];
  const near = new Mesh(undefined, stone);
  const far = new Mesh(undefined, stone);
  const shadowOnly = new Mesh(undefined, stone);
  shadowOnly.layers.set(4);
  const fence = new Mesh(undefined, wood);
  const always = new Mesh(undefined, wood);
  always.frustumCulled = false;
  const all = [near, far, shadowOnly, fence, always];
  const end = showOneOfEach(new Group().add(...all));
  expect(all.map((mesh) => mesh.frustumCulled)).toEqual([false, true, false, false, false]);
  end();
  expect(all.map((mesh) => mesh.frustumCulled)).toEqual([true, true, true, true, false]);
});
