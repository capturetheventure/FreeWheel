import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  Mesh,
  Sphere,
  Vector3,
  type Camera,
  type InstancedBufferGeometry,
  type Material,
} from 'three/webgpu';
import type { Ground } from '../ground';
import { SHADOW_LAYERS, type Footprint, type SunShadows } from '../shadows';
import type { Terrain } from '../terrain';
import type { WorldTextures } from '../textures';
import { freeShare, type Crown } from './crowns';
import { CELL, plantCell, type Obstacles, type Plant, type PlantedTree } from './placement';
import {
  createCasterMaterial,
  createImpostorMaterial,
  createPlantMaterial,
  type Band,
  type PlantUniforms,
} from './plantMaterials';
import { portraitSize, shareGeometry } from './portraits';
import { isLow } from './species';
import type { Stock, Stocked } from './stock';

/** Full models give way to simpler ones here, and those to portraits. */
const NEAR_BAND: Band = [22, 30];
const MIDDLE_BAND: Band = [66, 82];
const FAR_BAND: Band = [2350, 2700];
/** Rebuild the lists of close plants after moving this far... */
const REFRESH_STEP = 5;
/** ...or turning this much (cosine of 6 degrees). */
const REFRESH_TURN = 0.9945;
/** Room beside the picture for that turn, in radians, and for a crown, in metres. */
const TURN_MARGIN = 0.14;
const CROWN_MARGIN = 9;
/** Cells this close are there before a world is shown. */
const IMMEDIATE_CELLS = 260;
/** Cells arriving within this distance may hold close plants or their shadows. */
const CLOSE_CELLS = 420;
const FIRST_BUDGET_MS = 6;
const BUDGET_MS = 1.2;
/** Plants the camera may meet are listed up to here, and again after the rider has moved so far. */
const CAMERA_REACH = 30;
const CAMERA_STEP = 8;
/** A crown's radius is that of its longest twigs; so much of it is leaves. */
const CROWN_FILLED = 0.85;
/** Portraits are drawn in groups of this many cells squared, to save draw calls. */
const BLOCK = 8;

interface Cell {
  plants: Plant[];
}

interface Block {
  mesh: Mesh<InstancedBufferGeometry> | null;
  cells: number;
  plants: Plant[];
  /** Cells arrived since the mesh was made. */
  stale: boolean;
}

/** By species, for those that grow here. */
type Lists = ReadonlyMap<number, PlantList>;

export function createTrees(
  ground: Ground,
  terrain: Terrain,
  obstacles: Obstacles,
  textures: WorldTextures,
  stock: Stock,
  uniforms: PlantUniforms,
  /** Trees that belong to the roadside. */
  avenues: readonly PlantedTree[],
) {
  const { species, portraits: sheet } = stock;
  const object = new Group();
  object.name = 'trees';
  const materials: Material[] = [];
  const keep = <T extends Material>(material: T): T => {
    materials.push(material);
    return material;
  };

  // Close plants: one list per species and version, refilled as the rider moves.
  const listEach = (make: (stocked: Stocked, id: number) => PlantList): Lists =>
    new Map([...species].map(([id, stocked]) => [id, make(stocked, id)]));
  const near = listEach(({ model, leaves }) =>
    new PlantList(model.near, keep(createPlantMaterial(model, leaves, textures, uniforms, null, NEAR_BAND)), 700),
  );
  const middle = listEach(({ model, leaves }) =>
    new PlantList(model.middle, keep(createPlantMaterial(model, leaves, textures, uniforms, NEAR_BAND, MIDDLE_BAND)), 4000),
  );
  const casters = new Map(
    [...species].map(([id, { model, leaves }]) => [id, keep(createCasterMaterial(model, leaves, textures, uniforms))]),
  );
  const nearCasters = listEach(({ model }, id) => new PlantList(model.middle, casters.get(id)!, 700, SHADOW_LAYERS.near));
  const middleCasters = listEach(({ model }, id) => new PlantList(model.middle, casters.get(id)!, 6000, SHADOW_LAYERS.middle));
  const farCasters = listEach(({ model }) =>
    new PlantList(model.hull, keep(createCasterMaterial(model, null, textures, uniforms)), 24000, SHADOW_LAYERS.far),
  );
  const lists = [near, middle, nearCasters, middleCasters, farCasters].flatMap((list) => [...list.values()]);
  for (const list of [near, middle]) {
    for (const plants of list.values()) plants.mesh.receiveShadow = true;
  }
  for (const list of lists) object.add(list.mesh);

  const impostor = keep(createImpostorMaterial(sheet, textures, uniforms, MIDDLE_BAND, FAR_BAND, ground.biome.flora.carpet));
  const card = createCard();
  // One of size 0, always there: the first portraits are put up after a world's
  // shaders were made, and making this one then takes a third of a second.
  const first = shareGeometry(card);
  for (const name of ['place', 'vary', 'kind']) {
    first.setAttribute(name, new InstancedBufferAttribute(new Float32Array(4), 4));
  }
  first.instanceCount = 1;
  const nobody = new Mesh(first, impostor);
  nobody.frustumCulled = false;
  nobody.receiveShadow = true;
  object.add(nobody);

  const planted = new Map<string, PlantedTree[]>();
  for (const tree of avenues) {
    const id = key(Math.floor(tree.x / CELL), Math.floor(tree.z / CELL));
    const list = planted.get(id);
    if (list) list.push(tree);
    else planted.set(id, [tree]);
  }

  const cells = new Map<string, Cell>();
  const blocks = new Map<string, Block>();
  const wanted: { x: number; z: number; distance: number }[] = [];
  const wantedFrom = new Vector3(Infinity, 0, 0);
  const listedFrom = new Vector3(Infinity, 0, 0);
  const listedTowards = new Vector3();
  let listedAngle = 0;
  const forward = new Vector3();
  const nearListedFrom = new Vector3(Infinity, 0, 0);
  const versions = { middle: 0, far: 0 };
  let newCells = false;
  let started = false;
  let blockTimer = 0;

  function update(rider: Vector3, camera: Camera | null, shadows: SunShadows): void {
    if (rider.distanceTo(wantedFrom) > CELL / 2) {
      wantedFrom.copy(rider);
      findCells(rider);
    }

    const deadline = performance.now() + (started && wanted.length < 400 ? BUDGET_MS : FIRST_BUDGET_MS);
    let failures = 0;
    for (let i = wanted.length - 1; i >= 0 && failures < 8; i--) {
      const { x, z, distance } = wanted[i]!;
      if (performance.now() > deadline) break;
      const plants = plantCell(ground, obstacles, terrain.surface, x, z, planted.get(key(x, z)));
      if (!plants) {
        failures++; // the ground there isn't built yet
        continue;
      }
      wanted.splice(i, 1);
      cells.set(key(x, z), { plants });
      const blockKey = key(Math.floor(x / BLOCK), Math.floor(z / BLOCK));
      const block = blocks.get(blockKey) ?? { mesh: null, cells: 0, plants: [], stale: false };
      block.cells++;
      for (const plant of plants) block.plants.push(plant);
      block.stale = true;
      blocks.set(blockKey, block);
      if (distance < CLOSE_CELLS) newCells = true;
    }
    started = true;

    // Remaking a block for each of its cells would upload everything many times over.
    blockTimer++;
    let remade = 0;
    for (const [id, block] of blocks) {
      if (!block.stale || (block.cells < BLOCK * BLOCK && blockTimer % 40 !== 0)) continue;
      remakeBlock(id, block);
      if (++remade >= 6) break;
    }

    const moved = newCells || rider.distanceTo(listedFrom) > REFRESH_STEP;
    const halfAngle = camera ? lookAlong(camera, forward) : Math.PI;
    if (moved || forward.dot(listedTowards) < REFRESH_TURN || halfAngle > listedAngle) {
      listedTowards.copy(forward);
      listedAngle = halfAngle;
      if (moved) listedFrom.copy(rider);
      const view = camera && { eye: camera.position, forward, halfAngle: halfAngle + TURN_MARGIN };
      const slack = REFRESH_STEP + 8;
      fill(near, rider, 0, NEAR_BAND[1] + slack, view);
      fill(middle, rider, NEAR_BAND[0] - slack, MIDDLE_BAND[1] + slack, view);
    }
    const nearMap = shadows.footprint('near');
    if (newCells || nearMap.centre.distanceTo(nearListedFrom) > REFRESH_STEP) {
      nearListedFrom.copy(nearMap.centre);
      fillCasters(nearCasters, shadows.footprint('near', REFRESH_STEP));
    }
    if (newCells || shadows.moved('middle')) {
      fillCasters(middleCasters, shadows.footprint('middle'));
      versions.middle++;
    }
    newCells = false;
    if (shadows.moved('far') || (remade > 0 && blockTimer % 40 === 0)) {
      fillCasters(farCasters, shadows.footprint('far'));
      versions.far++;
    }
  }

  /** Lists the missing cells in view, nearest last, and drops those far behind. */
  function findCells(rider: Vector3): void {
    wanted.length = 0;
    const reach = Math.ceil(FAR_BAND[1] / CELL);
    const cx = Math.floor(rider.x / CELL);
    const cz = Math.floor(rider.z / CELL);
    for (let z = cz - reach; z <= cz + reach; z++) {
      for (let x = cx - reach; x <= cx + reach; x++) {
        const distance = Math.hypot((x + 0.5) * CELL - rider.x, (z + 0.5) * CELL - rider.z);
        if (distance < FAR_BAND[1] + CELL && !cells.has(key(x, z))) wanted.push({ x, z, distance });
      }
    }
    wanted.sort((a, b) => b.distance - a.distance);

    const size = CELL * BLOCK;
    for (const [id, block] of blocks) {
      const [bx, bz] = id.split(',').map(Number) as [number, number];
      const distance = Math.hypot((bx + 0.5) * size - rider.x, (bz + 0.5) * size - rider.z);
      if (distance < FAR_BAND[1] + size * 1.6) continue;
      dropMesh(block);
      blocks.delete(id);
      for (let z = 0; z < BLOCK; z++) {
        for (let x = 0; x < BLOCK; x++) cells.delete(key(bx * BLOCK + x, bz * BLOCK + z));
      }
    }
  }

  function fill(
    list: Lists,
    rider: Vector3,
    from: number,
    to: number,
    /** Leaves out what is outside the picture. */
    view: { eye: Vector3; forward: Vector3; halfAngle: number } | null,
  ): void {
    const chosen: { plant: Plant; distance: number }[] = [];
    const sin = view ? Math.sin(Math.min(view.halfAngle, Math.PI / 2)) : 0;
    const cos = view ? Math.cos(Math.min(view.halfAngle, Math.PI / 2)) : 0;
    for (const plant of plantsWithin(rider, to)) {
      const d = Math.hypot(plant.x - rider.x, plant.z - rider.z);
      if (d < from || d > to) continue;
      if (view) {
        const dx = plant.x - view.eye.x;
        const dz = plant.z - view.eye.z;
        const ahead = dx * view.forward.x + dz * view.forward.z;
        const aside = Math.abs(dx * view.forward.z - dz * view.forward.x);
        // Distance outside the edge of the picture.
        if (aside * cos - ahead * sin > CROWN_MARGIN) continue;
      }
      chosen.push({ plant, distance: d });
    }
    begin(list, rider);
    // Nearest first: what they cover then never has to be shaded.
    if (view) chosen.sort((a, b) => a.distance - b.distance);
    for (const { plant } of chosen) list.get(plant.species)!.add(plant);
    for (const l of list.values()) l.end();
  }

  /** Every plant whose shadow falls into a map, near or far, seen or unseen. */
  function fillCasters(list: Lists, footprint: Footprint): void {
    begin(list, footprint.centre);
    for (const plant of plantsWithin(footprint.centre, footprint.reach)) {
      const { height, radius } = species.get(plant.species)!.model;
      const tall = height * plant.scale * plant.stretch;
      if (footprint.touches(plant.x, plant.y, plant.z, tall, radius * plant.scale)) {
        list.get(plant.species)!.add(plant);
      }
    }
    for (const l of list.values()) l.end();
  }

  function begin(list: Lists, near: Vector3): void {
    // Whole kilometres, so that positions relative to it stay precise.
    const originX = Math.round(near.x / 1024) * 1024;
    const originZ = Math.round(near.z / 1024) * 1024;
    for (const l of list.values()) l.begin(originX, originZ);
  }

  /** All plants up to a distance, and some beyond. */
  function* plantsWithin(from: Vector3, distance: number): Generator<Plant> {
    for (let z = Math.floor((from.z - distance) / CELL); z * CELL <= from.z + distance; z++) {
      for (let x = Math.floor((from.x - distance) / CELL); x * CELL <= from.x + distance; x++) {
        const cell = cells.get(key(x, z));
        if (!cell) continue;
        if (Math.hypot((x + 0.5) * CELL - from.x, (z + 0.5) * CELL - from.z) > distance + CELL) continue;
        yield* cell.plants;
      }
    }
  }

  const crowns: Crown[] = [];
  const crownsFrom = new Vector3(Infinity, 0, 0);

  /** See `World.freeSight`. */
  function freeSight(from: Vector3, to: Vector3): number {
    if (from.distanceTo(crownsFrom) > CAMERA_STEP) {
      crownsFrom.copy(from);
      crowns.length = 0;
      for (const { x, y, z, scale, stretch, species } of plantsWithin(from, CAMERA_REACH)) {
        if (Math.hypot(x - from.x, z - from.z) > CAMERA_REACH) continue;
        const { height, radius, underside } = stock.species.get(species)!.model;
        const tall = scale * stretch;
        crowns.push({ x, z, bottom: y + underside * tall, top: y + height * tall, radius: radius * scale * CROWN_FILLED });
      }
    }
    return freeShare(from, to, crowns, 0.5);
  }

  function remakeBlock(id: string, block: Block): void {
    dropMesh(block);
    block.stale = false;
    // Bushes are too small to see where portraits begin to matter.
    const plants = block.plants.filter((p) => !isLow(p.species) || p.scale > 0.5);
    if (plants.length === 0) return;
    const [bx, bz] = id.split(',').map(Number) as [number, number];
    const size = CELL * BLOCK;
    const geometry = shareGeometry(card);
    const placeData = new Float32Array(plants.length * 4);
    const varyData = new Float32Array(plants.length * 4);
    const kindData = new Float32Array(plants.length * 4);
    let low = Infinity;
    let high = -Infinity;
    plants.forEach((plant, i) => {
      writePlant(plant, i, placeData, varyData, bx * size, bz * size);
      const { model, row } = species.get(plant.species)!;
      const { width, height } = portraitSize(model);
      kindData.set([row, width, height, model.dense], i * 4);
      low = Math.min(low, plant.y);
      high = Math.max(high, plant.y + height * plant.scale);
    });
    geometry.setAttribute('place', new InstancedBufferAttribute(placeData, 4));
    geometry.setAttribute('vary', new InstancedBufferAttribute(varyData, 4));
    geometry.setAttribute('kind', new InstancedBufferAttribute(kindData, 4));
    geometry.instanceCount = plants.length;
    geometry.boundingSphere = new Sphere(
      new Vector3(size / 2, (low + high) / 2, size / 2),
      Math.hypot(size, size, high - low) / 2 + 12,
    );
    block.mesh = new Mesh(geometry, impostor);
    block.mesh.position.set(bx * size, 0, bz * size);
    block.mesh.receiveShadow = true;
    object.add(block.mesh);
  }

  function dropMesh(block: Block): void {
    if (!block.mesh) return;
    object.remove(block.mesh);
    block.mesh.geometry.dispose();
    block.mesh = null;
  }

  return {
    object,
    /** Changes when shadow maps of standing things are out of date. */
    versions,
    update,
    freeSight,
    /** Whether all plants around the rider are there, after an update. */
    ready: () => wanted.length === 0 || wanted.at(-1)!.distance >= IMMEDIATE_CELLS,
    dispose() {
      for (const block of blocks.values()) dropMesh(block);
      for (const list of lists) list.dispose();
      for (const material of materials) material.dispose();
      first.dispose();
      card.dispose();
    },
  };
}

/** The camera's level direction, and half the horizontal width of its picture in radians. */
function lookAlong(camera: Camera, forward: Vector3): number {
  camera.getWorldDirection(forward).setY(0).normalize();
  const e = camera.projectionMatrix.elements;
  return Math.atan(1 / e[0]!);
}

/** One species in one version, for a changing set of plants. */
export class PlantList {
  readonly mesh: Mesh<InstancedBufferGeometry>;
  private readonly place: InstancedBufferAttribute;
  private readonly vary: InstancedBufferAttribute;
  private readonly capacity: number;
  private count = 0;
  private originX = 0;
  private originZ = 0;

  constructor(model: BufferGeometry, material: Material, capacity: number, shadowLayer?: number) {
    this.capacity = capacity;
    const geometry = shareGeometry(model);
    this.place = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.vary = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    for (const attribute of [this.place, this.vary]) attribute.setUsage(DynamicDrawUsage);
    geometry.setAttribute('place', this.place);
    geometry.setAttribute('vary', this.vary);
    geometry.instanceCount = 0;
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false; // always all around the rider
    this.mesh.visible = false;
    if (shadowLayer !== undefined) {
      this.mesh.castShadow = true;
      this.mesh.layers.set(shadowLayer);
    }
  }

  begin(originX: number, originZ: number): void {
    this.count = 0;
    this.originX = originX;
    this.originZ = originZ;
  }

  add(plant: Plant): void {
    if (this.count === this.capacity) return;
    writePlant(
      plant,
      this.count++,
      this.place.array as Float32Array,
      this.vary.array as Float32Array,
      this.originX,
      this.originZ,
    );
  }

  end(): void {
    if (this.count === 0) {
      // A plant of size 0, for as long as there is no other: the shaders would else be
      // made when the first one comes close, and hold up the ride by a third of a second.
      (this.place.array as Float32Array).fill(0, 0, 4);
      this.count = 1;
    }
    this.mesh.position.set(this.originX, 0, this.originZ);
    this.mesh.geometry.instanceCount = this.count;
    this.mesh.visible = true;
    for (const attribute of [this.place, this.vary]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, this.count * 4);
      attribute.needsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

function writePlant(
  plant: Plant,
  i: number,
  place: Float32Array,
  vary: Float32Array,
  originX: number,
  originZ: number,
): void {
  place[i * 4] = plant.x - originX;
  place[i * 4 + 1] = plant.y;
  place[i * 4 + 2] = plant.z - originZ;
  place[i * 4 + 3] = plant.scale;
  vary[i * 4] = Math.cos(plant.yaw);
  vary[i * 4 + 1] = Math.sin(plant.yaw);
  vary[i * 4 + 2] = plant.tone;
  vary[i * 4 + 3] = plant.stretch;
}

function createCard(): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0]), 3),
  );
  geometry.setAttribute(
    'normal',
    new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3),
  );
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  return geometry;
}

function key(x: number, z: number): string {
  return `${x},${z}`;
}
