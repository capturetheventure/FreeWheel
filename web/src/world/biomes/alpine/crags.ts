import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicNodeMaterial, type Renderer } from 'three/webgpu';
import type { Ground } from '../../ground';
import { SHADOW_LAYERS } from '../../shadows';
import type { WorldTextures } from '../../textures';
import type { Biome, Part, Setting } from '../biome';
import { MARGIN, middleOf, type Block, type Rock } from './carve';
import type { Massif } from './massifs';
import { Quarry } from './quarry';
import { createCragMaterial } from './rock';

/**
 * The rock itself: walls hundreds of metres high, with towers and clefts, which
 * a height field can't have. `carve.ts` has their shape.
 */
export function* createCrags(
  ground: Ground,
  massifs: readonly Massif[],
  textures: WorldTextures,
  biome: Biome,
  setting: Setting,
): Generator<void, Part> {
  const object = new Group();
  object.name = 'crags';
  const material = createCragMaterial(textures, biome, setting);
  const shade = new MeshBasicNodeMaterial();
  const geometries: BufferGeometry[] = [];
  /** Those whose numbers are still in memory here. */
  let held: BufferGeometry[] = [];
  let quarry: Quarry | undefined;
  const dispose = () => {
    for (const geometry of geometries) geometry.dispose();
    material.dispose();
    shade.dispose();
  };
  let complete = false;
  try {
    const blocks: Block[] = [];
    for (const massif of massifs) blocks.push(yield* blockOf(massif, ground));
    quarry = new Quarry(blocks);
    for (const [i, massif] of massifs.entries()) {
      const geometry = geometryOf(yield* quarry.fetch(i));
      geometries.push(geometry);
      held.push(geometry);
      add(massif, geometry);
      yield;
    }
    complete = true;
  } finally {
    quarry?.dispose();
    if (!complete) dispose();
  }
  return { object, dispose };

  /** Of all of them, since one behind the rider may not be drawn for a long time. */
  function letGo(renderer: unknown): void {
    if (!complete || held.length === 0) return;
    held = held.filter((geometry) => !release(renderer as Renderer, geometry));
  }

  function add(massif: Massif, geometry: BufferGeometry): void {
    const meshes: Mesh[] = [new Mesh(geometry, material)];
    meshes[0]!.receiveShadow = true;
    if (massif.coarse <= 1) {
      // Only the map of the hills reaches this far.
      const caster = new Mesh(geometry, shade);
      caster.castShadow = true;
      caster.layers.set(SHADOW_LAYERS.hills);
      meshes.push(caster);
    }
    const { x, z } = middleOf(massif);
    for (const mesh of meshes) {
      mesh.position.set(x, 0, z);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.onAfterRender = letGo;
      object.add(mesh);
    }
  }
}

/** Metres between two heights of the land that a massif is told. */
const LAND_STEP = 32;

/** All that is needed to carve a massif, as plain data for a worker. */
export function* blockOf({ path, length, seed, coarse, gullies, step: isStep }: Massif, ground: Ground): Generator<void, Block> {
  const reach = Math.max(...path.map((p) => p.half)) + MARGIN;
  const step = LAND_STEP * (coarse > 1 ? 2 : 1);
  const x = Math.min(...path.map((p) => p.x)) - reach;
  const z = Math.min(...path.map((p) => p.z)) - reach;
  const across = Math.ceil((Math.max(...path.map((p) => p.x)) + reach - x) / step) + 1;
  const down = Math.ceil((Math.max(...path.map((p) => p.z)) + reach - z) / step) + 1;
  const heights = new Float32Array(across * down);
  let last = 0;
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      const [px, pz] = [x + i * step, z + j * step];
      // Far from the ridge nobody asks.
      if (path.some((p) => (p.x - px) ** 2 + (p.z - pz) ** 2 < (reach + 80) ** 2)) last = ground.height(px, pz);
      heights[j * across + i] = last;
    }
    yield;
  }
  return { path, length, seed, coarse, gullies, step: isStep, land: { x, z, step, across, heights } };
}

function geometryOf({ position, normal, relief, index }: Rock): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 4, true));
  geometry.setAttribute('relief', new BufferAttribute(relief, 4, true));
  geometry.setIndex(new BufferAttribute(index, 1));
  // Culling asks for it when the numbers may be gone.
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Lets go of the numbers of a geometry once the graphics card has its copy: they
 * are some 40 MB in all. False if it doesn't have all of them yet, as while the
 * materials are only being compiled.
 */
export function release(renderer: Renderer, geometry: BufferGeometry): boolean {
  const backend = renderer.backend as unknown as { has(attribute: object): boolean };
  const attributes = [geometry.index!, ...Object.values(geometry.attributes)] as BufferAttribute[];
  if (!attributes.every((attribute) => backend.has(attribute))) return false;
  // The renderer still asks for the kind of array, and `count` stays.
  for (const attribute of attributes) attribute.array = attribute.array.slice(0, 0);
  return true;
}
