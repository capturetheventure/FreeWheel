import { BufferAttribute, BufferGeometry, Group, Mesh, Sphere, type Material } from 'three/webgpu';
import type { Sea } from './biomes/biome';
import type { Ground } from './ground';
import { smoothstep } from './noise';
import { SHADOW_LAYERS } from './shadows';
import { DISTANT_SIZE, ROOT_SIZE, TILE_CELLS, tilesFor, type Tile } from './terrainTiles';
import type { WorldFrame } from './types';

/** Terrain is built this far around the rider; haze hides the edge. */
const VIEW_DISTANCE = 9000;
/** Dropped only well past that, so riding along a border doesn't rebuild. */
const KEEP_DISTANCE = 11000;
/** Squares of land this close are drawn at full detail. */
const DETAIL_DISTANCE = 3000;
/** And go back to coarse only beyond this. */
const DETAIL_KEEP_DISTANCE = 5500;
/** Built in detail before a world is shown; beyond, a rough version is there. */
const IMMEDIATE_DISTANCE = 450;
/** Milliseconds per call for building: first until all is there once, then on the way. */
const FIRST_BUDGET_MS = 9;
const BUDGET_MS = 2.5;

/** Finished tiles are joined into squares of this size: hundreds of small draws cost more than their triangles. */
const JOINED_SIZE = 512;
/** The rough land gives way to the detailed in squares of this size. */
const SWAP_SIZE = 256;

const SIDE = TILE_CELLS + 1;
/** Of a tile, worked out before the clock is looked at. */
const ROWS = 2;
/** In the geometry of a tile, where the whole grid comes once more, further down. */
const LOWERED = SIDE * SIDE + 4 * SIDE;

/** A point on the drawn terrain, filled in by `Terrain.surface`. */
export interface SurfacePoint {
  y: number;
  /** Vertical part of the surface normal: 1 is flat. */
  flatness: number;
}

interface BuiltTile extends Tile {
  heights: Float32Array;
}

/** One level of detail of one root square. */
interface Patch {
  group: Group;
  pending: Tile[];
  tiles: Map<number, BuiltTile>;
  /** Tiles still drawn one by one, by the square they will be joined into. */
  loose: Map<string, Mesh[]>;
  /** Squares the rough land still covers: how many tiles are missing, and what is there already. */
  covered: Map<number, { missing: number; hidden: Mesh[] }>;
}

/** A whole root square in a few large triangles, with holes where the detailed land is finished. */
interface Rough {
  group: Group;
  geometry: BufferGeometry;
}

interface Root {
  x: number;
  z: number;
  /** Until there is something better. What stands far away must never stand on nothing. */
  rough: Rough | null;
  shown: Patch | null;
  shownFine: boolean;
  /** Being built; replaces `shown` once complete, so there is never a hole. */
  next: Patch | null;
  nextFine: boolean;
}

export type Terrain = ReturnType<typeof createTerrain>;

export function createTerrain(ground: Ground, material: Material, sea?: Pick<Sea, 'level' | 'material'>) {
  const object = new Group();
  object.name = 'terrain';
  const index = createIndex();
  const roots = new Map<string, Root>();
  let filled = false;
  /** `patch` is null for rough land. */
  let job: { root: Root; patch: Patch | null; steps: Generator<void, void>; joins: boolean } | null = null;

  /** Starts on the squares that have come near and drops those left behind. */
  function choose(x: number, z: number): void {
    const reach = Math.ceil(VIEW_DISTANCE / ROOT_SIZE);
    const cx = Math.floor(x / ROOT_SIZE);
    const cz = Math.floor(z / ROOT_SIZE);
    for (let j = cz - reach; j <= cz + reach; j++) {
      for (let i = cx - reach; i <= cx + reach; i++) {
        const key = `${i},${j}`;
        const rx = i * ROOT_SIZE;
        const rz = j * ROOT_SIZE;
        const distance = boxDistance(x, z, rx, rz, ROOT_SIZE);
        if (distance > VIEW_DISTANCE) continue;
        let root = roots.get(key);
        if (!root) {
          root = { x: rx, z: rz, rough: null, shown: null, shownFine: false, next: null, nextFine: false };
          roots.set(key, root);
          startPatch(root, distance < DETAIL_DISTANCE);
          continue;
        }
        const current = root.next ? root.nextFine : root.shownFine;
        if (!current && distance < DETAIL_DISTANCE) startPatch(root, true);
        else if (current && distance > DETAIL_KEEP_DISTANCE) startPatch(root, false);
      }
    }

    for (const [key, root] of roots) {
      if (boxDistance(x, z, root.x, root.z, ROOT_SIZE) <= KEEP_DISTANCE) continue;
      disposePatch(root.shown);
      disposePatch(root.next);
      disposeRough(root);
      if (job?.root === root) job = null;
      roots.delete(key);
    }
  }

  /** Rough land all around a place, all there is before `update` puts the detailed in its stead. */
  function* outline(x: number, z: number): Generator<void, void> {
    choose(x, z);
    for (let root = nearestBare(x, z); root; root = nearestBare(x, z)) yield* buildRough(root);
  }

  function update({ riderPosition: { x, z } }: Pick<WorldFrame, 'riderPosition'>): void {
    choose(x, z);
    const deadline = performance.now() + (filled ? BUDGET_MS : FIRST_BUDGET_MS);
    for (;;) {
      if (!job) {
        const bare = nearestBare(x, z);
        if (bare) {
          job = { root: bare, patch: null, steps: buildRough(bare), joins: false };
          continue;
        }
        const next = nearestPending(x, z);
        const join = next ? null : nextToJoin();
        if (join) {
          job = { ...join, steps: joinTiles(join.patch, join.square), joins: true };
          continue;
        }
        if (!next) {
          filled = true;
          break;
        }
        next.patch.pending.splice(next.index, 1);
        job = {
          root: next.root,
          patch: next.patch,
          steps: buildTile(next.root, next.patch, next.tile),
          joins: false,
        };
      }
      if (job.steps.next().done) finishJob();
      if (performance.now() > deadline) break;
    }
  }

  function startPatch(root: Root, fine: boolean): void {
    disposePatch(root.next);
    if (job?.root === root) job = null;
    if (root.rough) cut(root.rough.geometry, () => true);
    const patch: Patch = {
      group: new Group(),
      pending: tilesFor(ground, root.x, root.z, fine ? undefined : DISTANT_SIZE),
      tiles: new Map(),
      loose: new Map(),
      covered: new Map(),
    };
    if (!root.shown) {
      for (const tile of patch.pending) {
        for (const square of squaresOf(tile)) {
          const covered = patch.covered.get(square);
          if (covered) covered.missing++;
          else patch.covered.set(square, { missing: 1, hidden: [] });
        }
      }
    }
    root.next = patch;
    root.nextFine = fine;
    // Only rough land to replace: show squares as they are finished.
    if (!root.shown) object.add(patch.group);
  }

  function finishJob(): void {
    const { root, patch, joins } = job!;
    job = null;
    if (!patch || joins || patch.pending.length > 0) return;
    disposePatch(root.shown);
    if (!patch.group.parent) object.add(patch.group);
    root.shown = patch;
    root.shownFine = root.nextFine;
    root.next = null;
    disposeRough(root);
  }

  /** The nearest square without any land. */
  function nearestBare(x: number, z: number): Root | null {
    let best: Root | null = null;
    let nearest = Infinity;
    for (const root of roots.values()) {
      if (root.rough || root.shown) continue;
      const distance = boxDistance(x, z, root.x, root.z, ROOT_SIZE);
      if (distance >= nearest) continue;
      nearest = distance;
      best = root;
    }
    return best;
  }

  function* buildRough(root: Root): Generator<void, void> {
    const tile = { x: root.x, z: root.z, size: ROOT_SIZE };
    const heights = yield* heightsOf(tile);
    const geometry = yield* createTileGeometry(ground, tile, heights, new BufferAttribute(index.array.slice(), 1), true);
    const group = new Group();
    addMeshes(group, geometry, tile.x, tile.z);
    object.add(group);
    root.rough = { group, geometry };
    if (root.next) cutFinished(root);
  }

  function disposeRough(root: Root): void {
    if (!root.rough) return;
    object.remove(root.rough.group);
    root.rough.geometry.dispose();
    root.rough = null;
  }

  /** Leaves out of the rough land what the detailed land covers by now. */
  function cutFinished({ x, z, rough, next }: Root): void {
    const cell = ROOT_SIZE / TILE_CELLS;
    cut(rough!.geometry, (i, j) => next!.covered.has(squareKey(x + i * cell, z + j * cell)));
  }

  function cut(geometry: BufferGeometry, keeps: (i: number, j: number) => boolean): void {
    const attribute = geometry.getIndex()!;
    const left = trianglesOf(keeps);
    (attribute.array as Uint16Array).set(left);
    attribute.needsUpdate = true;
    geometry.setDrawRange(0, left.length);
  }

  function nearestPending(x: number, z: number) {
    let best: { root: Root; patch: Patch; index: number; tile: Tile; distance: number } | null =
      null;
    for (const root of roots.values()) {
      const patch = root.next;
      if (!patch) continue;
      if (best && boxDistance(x, z, root.x, root.z, ROOT_SIZE) >= best.distance) continue;
      for (let i = 0; i < patch.pending.length; i++) {
        const tile = patch.pending[i]!;
        // Whole squares one after the other, as only whole ones are shown.
        const size = Math.max(tile.size, SWAP_SIZE);
        const distance = boxDistance(x, z, Math.floor(tile.x / size) * size, Math.floor(tile.z / size) * size, size);
        if (!best || distance < best.distance) best = { root, patch, index: i, tile, distance };
      }
    }
    return best;
  }

  /** A few rows at a time, so that no frame has to wait for a whole tile. */
  function* heightsOf(tile: Tile): Generator<void, Float64Array> {
    const cell = tile.size / TILE_CELLS;
    const wide = SIDE + 2; // one extra ring, for normals that match the neighbours'
    const heights = new Float64Array(wide * wide);
    for (let j = 0; j < wide; j++) {
      for (let i = 0; i < wide; i++) {
        heights[j * wide + i] = ground.height(tile.x + (i - 1) * cell, tile.z + (j - 1) * cell);
      }
      if (j % ROWS === ROWS - 1) yield;
    }
    return heights;
  }

  function* buildTile(root: Root, patch: Patch, tile: Tile): Generator<void, void> {
    const heights = yield* heightsOf(tile);
    const wide = SIDE + 2;
    const geometry = yield* createTileGeometry(ground, tile, heights, index);
    const meshes = addMeshes(patch.group, geometry, tile.x, tile.z);
    const mesh = meshes[0]!;
    if (tile.size < JOINED_SIZE) {
      const square = `${Math.floor(tile.x / JOINED_SIZE)},${Math.floor(tile.z / JOINED_SIZE)}`;
      const loose = patch.loose.get(square);
      if (loose) loose.push(mesh);
      else patch.loose.set(square, [mesh]);
    }
    const kept = new Float32Array(SIDE * SIDE);
    for (let j = 0; j < SIDE; j++) {
      for (let i = 0; i < SIDE; i++) kept[j * SIDE + i] = heights[(j + 1) * wide + i + 1]!;
    }
    patch.tiles.set(tileKey(tile.x, tile.z, tile.size), { ...tile, heights: kept });
    if (patch.covered.size > 0) uncover(root, patch, tile, meshes);
  }

  /** Puts a finished tile in place of the rough land, once all others of its square are there too. */
  function uncover(root: Root, patch: Patch, tile: Tile, drawn: readonly Mesh[]): void {
    let complete = false;
    for (const square of squaresOf(tile)) {
      const covered = patch.covered.get(square)!;
      covered.hidden.push(...drawn);
      for (const mesh of drawn) mesh.visible = false;
      if (--covered.missing > 0) continue;
      for (const mesh of covered.hidden) mesh.visible = true;
      patch.covered.delete(square);
      complete = true;
    }
    if (complete && root.rough) cutFinished(root);
  }

  /** The land first, then what goes with it. */
  function addMeshes(group: Group, geometry: BufferGeometry, x: number, z: number): Mesh[] {
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    // Hills shade each other, but in a wide shadow map only: in the finer
    // ones the ground would mostly shade itself, in speckles.
    const caster = new Mesh(geometry, material);
    caster.castShadow = true;
    caster.layers.set(SHADOW_LAYERS.hills);
    const meshes = [mesh, caster];
    if (sea && lowestOf(geometry) < sea.level) {
      // The water lies above the floor that the geometry has: neither may be left out for being off the screen.
      const room = geometry.boundingBox!.clone();
      room.max.y = Math.max(room.max.y, sea.level + 1);
      geometry.boundingSphere = room.getBoundingSphere(new Sphere());
      const water = new Mesh(geometry, sea.material);
      water.receiveShadow = true;
      meshes.push(water);
    }
    for (const m of meshes) {
      m.position.set(x, 0, z);
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      group.add(m);
    }
    return meshes;
  }

  /** A square of a finished patch whose tiles are still separate. */
  function nextToJoin(): { root: Root; patch: Patch; square: string } | null {
    for (const root of roots.values()) {
      if (root.next || !root.shown) continue;
      for (const square of root.shown.loose.keys()) return { root, patch: root.shown, square };
    }
    return null;
  }

  /** Replaces the tiles of a square by a single mesh of the same triangles. */
  function* joinTiles(patch: Patch, square: string): Generator<void, void> {
    const meshes = patch.loose.get(square)!;
    const [x, z] = square.split(',').map((n) => Number(n) * JOINED_SIZE) as [number, number];
    const joined = yield* joinGeometries(meshes, x, z);
    addMeshes(patch.group, joined, x, z);
    const replaced = new Set(meshes.map((mesh) => mesh.geometry));
    for (const mesh of [...patch.group.children] as Mesh[]) {
      if (replaced.has(mesh.geometry)) patch.group.remove(mesh);
    }
    for (const geometry of replaced) geometry.dispose();
    patch.loose.delete(square);
  }

  /**
   * The drawn surface at a point: exactly the triangle there, not the smooth
   * function behind it, so things placed by it neither float nor sink. Returns
   * false where the ground isn't built yet or is only a distant version.
   */
  function surface(x: number, z: number, out: SurfacePoint): boolean {
    const rx = Math.floor(x / ROOT_SIZE);
    const rz = Math.floor(z / ROOT_SIZE);
    const root = roots.get(`${rx},${rz}`);
    if (!root) return false;
    const patch = root.shownFine ? root.shown : !root.shown && root.nextFine ? root.next : null;
    if (!patch) return false;
    for (let size = ROOT_SIZE; size >= 1; size /= 2) {
      const tx = Math.floor(x / size) * size;
      const tz = Math.floor(z / size) * size;
      const tile = patch.tiles.get(tileKey(tx, tz, size));
      if (tile) {
        interpolate(tile.heights, tile.size / TILE_CELLS, x - tile.x, z - tile.z, out);
        return true;
      }
    }
    return false;
  }

  function disposePatch(patch: Patch | null): void {
    if (!patch) return;
    object.remove(patch.group);
    for (const mesh of patch.group.children) (mesh as Mesh).geometry.dispose();
  }

  return {
    object,
    outline,
    update,
    surface,
    /** Whether the land around a place is there, after updates for that place. */
    ready(x: number, z: number): boolean {
      if (roots.size === 0) return false;
      const building = job && !job.joins && [...roots.values()].some((r) => r === job!.root && !r.shown);
      if (building || nearestBare(x, z)) return false;
      const next = nearestPending(x, z);
      return !next || next.distance >= IMMEDIATE_DISTANCE;
    },
    dispose() {
      for (const root of roots.values()) {
        disposePatch(root.shown);
        disposePatch(root.next);
        disposeRough(root);
      }
      roots.clear();
      job = null;
    },
  };
}

/** All meshes in one geometry placed at `x`, `z`. Pauses now and then, as it copies megabytes. */
export function* joinGeometries(
  meshes: readonly Mesh[],
  x: number,
  z: number,
): Generator<void, BufferGeometry> {
  const joined = new BufferGeometry();
  const first = meshes[0]!.geometry;
  const vertices = first.getAttribute('position').count;
  const triangles = first.getIndex()!.array;
  const index = new Uint32Array(triangles.length * meshes.length);
  const names = ['position', 'normal', 'cover'] as const;
  const arrays = names.map((name) => {
    const { array, itemSize, normalized } = first.getAttribute(name) as BufferAttribute;
    const Kind = array.constructor as new (length: number) => Float32Array | Uint8Array;
    const all = new Kind(array.length * meshes.length);
    joined.setAttribute(name, new BufferAttribute(all, itemSize, normalized));
    return all;
  });
  for (let i = 0; i < meshes.length; i++) {
    const { geometry, position } = meshes[i]!;
    names.forEach((name, k) => {
      const { array } = geometry.getAttribute(name);
      arrays[k]!.set(array, i * array.length);
    });
    const places = arrays[0]!;
    for (let v = i * vertices; v < (i + 1) * vertices; v++) {
      places[v * 3]! += position.x - x;
      places[v * 3 + 2]! += position.z - z;
    }
    for (let t = 0; t < triangles.length; t++) {
      index[i * triangles.length + t] = triangles[t]! + i * vertices;
    }
    if (i % 8 === 7) yield;
  }
  joined.setIndex(new BufferAttribute(index, 1));
  return joined;
}

/** Height and slope inside a tile, on the same two triangles per cell as `createIndex`. */
export function interpolate(
  heights: ArrayLike<number>,
  cell: number,
  x: number,
  z: number,
  out: SurfacePoint,
): void {
  const i = Math.min(Math.max(Math.floor(x / cell), 0), TILE_CELLS - 1);
  const j = Math.min(Math.max(Math.floor(z / cell), 0), TILE_CELLS - 1);
  const u = x / cell - i;
  const v = z / cell - j;
  const a = heights[j * SIDE + i]!;
  const b = heights[j * SIDE + i + 1]!;
  const c = heights[(j + 1) * SIDE + i]!;
  const d = heights[(j + 1) * SIDE + i + 1]!;
  const lower = u + v <= 1;
  const du = lower ? b - a : d - c;
  const dv = lower ? c - a : d - b;
  out.y = lower ? a + u * du + v * dv : d - (1 - u) * du - (1 - v) * dv;
  out.flatness = cell / Math.hypot(du, dv, cell);
}

function lowestOf(geometry: BufferGeometry): number {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  return geometry.boundingBox!.min.y;
}

function tileKey(x: number, z: number, size: number): number {
  // Tiles start at multiples of their size; roots are 2 km, so 17 bits each hold any route.
  return ((x / 64 + 65536) * 131072 + (z / 64 + 65536)) * 64 + Math.log2(size);
}

function squareKey(x: number, z: number): number {
  return (Math.floor(x / SWAP_SIZE) + 32768) * 65536 + Math.floor(z / SWAP_SIZE) + 32768;
}

/** The squares a tile lies in, or that lie in the tile. */
function* squaresOf({ x, z, size }: Tile): Generator<number, void> {
  for (let dx = 0; dx < size; dx += SWAP_SIZE) {
    for (let dz = 0; dz < size; dz += SWAP_SIZE) yield squareKey(x + dx, z + dz);
  }
}

function boxDistance(x: number, z: number, minX: number, minZ: number, size: number): number {
  const dx = Math.max(minX - x, 0, x - (minX + size));
  const dz = Math.max(minZ - z, 0, z - (minZ + size));
  return Math.hypot(dx, dz);
}

/**
 * A grid of heights plus a skirt: a strip hanging down from the border that
 * hides the hairline cracks between tiles of different detail. The `cover`
 * attribute is how wooded, how farmed, how close to the road and how stony a
 * point is. With `curtains`, holes cut into it can have such a skirt as well.
 */
/** Asks as much of the ground as its heights do, so it pauses now and then as well. */
function* createTileGeometry(
  ground: Ground,
  tile: Tile,
  heights: Float64Array,
  index: BufferAttribute,
  curtains = false,
): Generator<void, BufferGeometry> {
  const cell = tile.size / TILE_CELLS;
  const wide = SIDE + 2;
  const vertices = LOWERED + (curtains ? SIDE * SIDE : 0);
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const cover = new Uint8Array(vertices * 4);
  const nearRoad = ground.roadNear(tile.x, tile.z, tile.size, 40);
  let v = 0;
  const put = (i: number, j: number, drop: number) => {
    const at = (j + 1) * wide + (i + 1);
    const nx = heights[at - 1]! - heights[at + 1]!;
    const nz = heights[at - wide]! - heights[at + wide]!;
    const ny = 2 * cell;
    const length = Math.hypot(nx, ny, nz);
    position[v * 3] = i * cell;
    position[v * 3 + 1] = heights[at]! - drop;
    position[v * 3 + 2] = j * cell;
    normal[v * 3] = nx / length;
    normal[v * 3 + 1] = ny / length;
    normal[v * 3 + 2] = nz / length;
    if (drop > 0) {
      // A skirt looks like the edge it hangs from.
      cover.copyWithin(v * 4, (j * SIDE + i) * 4, (j * SIDE + i) * 4 + 4);
    } else {
      const x = tile.x + i * cell;
      const z = tile.z + j * cell;
      const y = heights[at]!;
      const wood = ground.wood(x, z, y, ny / length);
      const road = nearRoad ? ground.roadDistance(x, z) : Infinity;
      const open = smoothstep(9, 15, road);
      cover[v * 4] = wood * smoothstep(7, 16, road) * 255;
      cover[v * 4 + 1] = ground.farm(x, z, ny / length, wood) * open * 255;
      cover[v * 4 + 2] = (1 - smoothstep(4, 14, road)) * 255;
      cover[v * 4 + 3] = ground.scree(x, z, y) * open * 255;
    }
    v++;
  };
  for (let j = 0; j < SIDE; j++) {
    for (let i = 0; i < SIDE; i++) put(i, j, 0);
    if (j % ROWS === ROWS - 1) yield;
  }
  const drop = cell * 1.5;
  for (let k = 0; k < SIDE; k++) put(k, 0, drop);
  for (let k = 0; k < SIDE; k++) put(k, TILE_CELLS, drop);
  for (let k = 0; k < SIDE; k++) put(0, k, drop);
  for (let k = 0; k < SIDE; k++) put(TILE_CELLS, k, drop);
  if (curtains) for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) put(i, j, drop);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('cover', new BufferAttribute(cover, 4, true));
  geometry.setIndex(index);
  return geometry;
}

/** The same triangles for every tile, so all of them share one index buffer. */
const createIndex = () => new BufferAttribute(trianglesOf(() => true), 1);

/** Two for every cell that is kept, the skirt along those at the border, and curtains round the holes. */
function trianglesOf(keeps: (i: number, j: number) => boolean): Uint16Array {
  const out: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => out.push(a, c, b, b, c, d);
  const last = TILE_CELLS - 1;
  for (let j = 0; j < TILE_CELLS; j++) {
    for (let i = 0; i < TILE_CELLS; i++) {
      const a = j * SIDE + i;
      if (!keeps(i, j)) continue;
      const [b, c, d] = [a + 1, a + SIDE, a + SIDE + 1];
      quad(a, b, c, d);
      if (j > 0 && !keeps(i, j - 1)) quad(LOWERED + a, LOWERED + b, a, b);
      if (j < last && !keeps(i, j + 1)) quad(c, d, LOWERED + c, LOWERED + d);
      if (i > 0 && !keeps(i - 1, j)) quad(LOWERED + a, a, LOWERED + c, c);
      if (i < last && !keeps(i + 1, j)) quad(b, LOWERED + b, d, LOWERED + d);
    }
  }
  const skirt = SIDE * SIDE;
  for (let k = 0; k < TILE_CELLS; k++) {
    const far = TILE_CELLS * SIDE;
    // Wound so each strip faces away from the tile.
    if (keeps(k, 0)) quad(skirt + k, skirt + k + 1, k, k + 1);
    if (keeps(k, last)) quad(far + k, far + k + 1, skirt + SIDE + k, skirt + SIDE + k + 1);
    if (keeps(0, k)) quad(skirt + 2 * SIDE + k, k * SIDE, skirt + 2 * SIDE + k + 1, (k + 1) * SIDE);
    if (keeps(last, k)) {
      quad(
        k * SIDE + TILE_CELLS,
        skirt + 3 * SIDE + k,
        (k + 1) * SIDE + TILE_CELLS,
        skirt + 3 * SIDE + k + 1,
      );
    }
  }
  return new Uint16Array(out);
}
