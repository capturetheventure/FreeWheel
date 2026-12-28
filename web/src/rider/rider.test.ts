import { Color, Mesh, Scene, SkinnedMesh, Vector4, type Material, type Node } from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import { createRider, DEFAULT_KIT, KITS, type Kit } from '.';
import { JERSEY_DESIGNS } from './kit';
import { readGltfBody } from './gltf/gltfBody';
import { createTestModel } from './gltf/testModel';

vi.mock('./gltf/loadGltfBody', () => ({
  loadGltfBody: async (url: string, heightM: number, build: number) => {
    if (url === 'missing.glb') throw new Error('not found');
    return readGltfBody(createTestModel(), heightM, build);
  },
}));

const bodiesIn = (scene: Scene) => {
  const names: string[] = [];
  scene.traverse((o) => {
    if (o instanceof SkinnedMesh) names.push(o.name);
  });
  return names;
};

it('shows nothing of a rider until all of it is made', async () => {
  const scene = new Scene();
  const rider = createRider({ scene });
  let done = false;
  void rider.ready.then(() => (done = true));
  let looks = 0;
  while (!done) {
    if (!done) expect([0, 2]).toContain(bodiesIn(scene).length);
    looks++;
    await new Promise((resolve) => setTimeout(resolve));
  }
  expect(looks).toBeGreaterThan(3);
  expect(bodiesIn(scene)).toContain('figure');
  rider.dispose();
  expect(scene.children).toEqual([]);
});

it('leaves nothing behind when it is not wanted any more before it is made', async () => {
  const scene = new Scene();
  const rider = createRider({ scene });
  rider.dispose();
  await rider.ready;
  expect(bodiesIn(scene)).toEqual([]);
});

it('wears the body from a file, and the built-in one if that fails', async () => {
  const scene = new Scene();
  const rider = createRider({ scene, modelUrl: 'body.glb' });
  await rider.ready;
  await vi.waitFor(() => {
    expect(bodiesIn(scene)).not.toContain('figure');
    expect(bodiesIn(scene).length).toBeGreaterThanOrEqual(2);
  });
  rider.dispose();

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const other = createRider({ scene, modelUrl: 'missing.glb' });
  await other.ready;
  expect(bodiesIn(scene)).toContain('figure');
  expect(warn).toHaveBeenCalledOnce();
  other.dispose();
  expect(scene.children).toEqual([]);
});

/** Everything drawn, and what the numbers of a kit are in its shaders. */
const wornIn = (scene: Scene) => {
  const materials = new Set<Material>();
  scene.traverse((o) => {
    if (o instanceof Mesh) for (const m of [o.material].flat()) materials.add(m as Material);
  });
  const colours = new Set<number>();
  let design = '';
  for (const material of materials) {
    (material as Material & { colorNode?: Node | null }).colorNode?.traverse((node) => {
      const { value } = node as Node & { value?: unknown };
      if (value instanceof Color) colours.add(value.getHex());
      if (value instanceof Vector4) design = JERSEY_DESIGNS[value.toArray().indexOf(1)]!;
    });
  }
  return { materials: [...materials], colours: [...colours].sort(), design };
};
const coloursOf = ({ design: _, ...colours }: Kit) => [...new Set(Object.values(colours))].sort();

it('changes the whole kit between two frames, with the same meshes and materials', async () => {
  const scene = new Scene();
  const rider = createRider({ scene });
  await rider.ready;
  const before = wornIn(scene);
  expect(before.colours).toEqual(coloursOf(DEFAULT_KIT));
  const bodies = bodiesIn(scene);
  for (const { kit } of Object.values(KITS)) {
    rider.setKit(kit);
    const now = wornIn(scene);
    expect(now.colours).toEqual(coloursOf(kit));
    expect(now.design).toBe(kit.design);
    expect(now.materials).toEqual(before.materials);
    expect(bodiesIn(scene)).toEqual(bodies);
  }
  rider.setKit({ jersey: 0x123456 });
  expect(wornIn(scene).colours).toEqual(coloursOf({ ...DEFAULT_KIT, jersey: 0x123456 }));
  rider.dispose();
  expect(scene.children).toEqual([]);
});

it('changes size once the new body is made, to the one asked for last', async () => {
  const scene = new Scene();
  const rider = createRider({ scene });
  await rider.ready;
  /** The figure's bounding sphere is as large as the body is tall; the bike's isn't. */
  const heights = () => {
    const found: string[] = [];
    scene.traverse((o) => {
      if (o instanceof SkinnedMesh) found.push(((o.boundingSphere!.radius / 1.2) * 1.8).toFixed(2));
    });
    return found;
  };
  expect(heights()).toContain('1.80');
  const bodies = bodiesIn(scene);
  const taller = rider.setBody({ heightM: 2.1 });
  expect(bodiesIn(scene)).toEqual(bodies);
  rider.setKit(KITS.green.kit);
  await Promise.all([taller, rider.setBody({ heightM: 1.5 })]);
  expect(heights()).toContain('1.50');
  expect(heights()).not.toContain('1.80');
  expect(heights()).not.toContain('2.10');
  expect(bodiesIn(scene)).toHaveLength(bodies.length);
  expect(wornIn(scene).colours).toEqual(coloursOf(KITS.green.kit));
  rider.dispose();
  expect(scene.children).toEqual([]);
});

it('appears in the kit chosen last, even if that was while it was made', async () => {
  const scene = new Scene();
  const rider = createRider({ scene, kit: KITS.white.kit });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(bodiesIn(scene)).toEqual([]);
  rider.setKit(KITS.green.kit);
  await rider.ready;
  expect(wornIn(scene).colours).toEqual(coloursOf(KITS.green.kit));
  rider.dispose();
});
