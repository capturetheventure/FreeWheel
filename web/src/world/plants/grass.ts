import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  Mesh,
  MeshStandardNodeMaterial,
  Sphere,
  Vector3,
  type InstancedBufferGeometry,
  type Node,
} from 'three/webgpu';
import {
  attribute,
  color,
  float,
  length,
  mix,
  modelWorldMatrix,
  normalize,
  positionGeometry,
  smoothstep,
  texture,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import type { Biome } from '../biomes/biome';
import { clearances, ROAD_CLEARANCE } from '../dimensions';
import type { Ground } from '../ground';
import { meadowColor, sway, toView } from '../materials';
import { fbm, hash2, mix as lerp, smoothstep as step } from '../noise';
import { vergeHeight } from '../road';
import type { SurfacePoint, Terrain } from '../terrain';
import type { WorldTextures } from '../textures';
import type { Obstacles } from './placement';
import type { PlantUniforms } from './plantMaterials';
import { shareGeometry } from './portraits';

type Vec3 = Node<'vec3'>;
type Float = Node<'float'>;

const CELL = 16;
/** Grass thins out with distance and ends here. */
const RANGE = 62;
/** Tufts per cell where grass is densest. */
const TUFTS = 3300;
/** No grass is planted further from the road than this: it is never close enough to see. */
const STRIP = 46;
/** Tufts planted per frame: a whole cell at once would be felt. */
const TUFTS_PER_FRAME = 900;
/** Until all is there once, before a world is shown, there are no frames to keep free: milliseconds per call. */
const FIRST_BUDGET_MS = 9;
const LATTICE = 9;
/** Kind of a tuft whose stalk carries seeds instead of a flower. */
const SEEDING = 4;

export interface Tufts {
  /** x, y, z (x and z relative to the cell) and size, four numbers per tuft. */
  place: Float32Array;
  /** Cosine and sine of the turn, colour tone, and what kind it is: grass, one of three flowers, or in seed. */
  vary: Float32Array;
  count: number;
  low: number;
  high: number;
}

/**
 * Grass and flowers of one cell. Tufts are ordered by how early they disappear
 * with distance, so a far cell can simply draw the first part of the list.
 */
export function plantTufts(...cell: Parameters<typeof growTufts>): Tufts | null {
  const growing = growTufts(...cell);
  for (;;) {
    const step = growing.next();
    if (step.done) return step.value;
  }
}

/** The same, with pauses. Null if there is no ground yet. */
function* growTufts(
  ground: Ground,
  obstacles: Obstacles,
  surface: (x: number, z: number, out: SurfacePoint) => boolean,
  cellX: number,
  cellZ: number,
): Generator<void, Tufts | null> {
  const { halfWidth } = ground.biome.road;
  const clear = clearances(halfWidth).grass;
  const minX = cellX * CELL;
  const minZ = cellZ * CELL;
  const point: SurfacePoint = { y: 0, flatness: 1 };

  // Distances to the road vary slowly: a coarse grid of them will do.
  const distances = new Float32Array(LATTICE * LATTICE);
  const pitch = CELL / (LATTICE - 1);
  let nearest = Infinity;
  for (let j = 0; j < LATTICE; j++) {
    for (let i = 0; i < LATTICE; i++) {
      const d = ground.roadDistance(minX + i * pitch, minZ + j * pitch);
      distances[j * LATTICE + i] = d;
      nearest = Math.min(nearest, d);
    }
  }
  const empty = { place: new Float32Array(), vary: new Float32Array(), count: 0, low: 0, high: 0 };
  if (nearest > STRIP) return empty;

  const place: number[] = [];
  const vary: number[] = [];
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < TUFTS; i++) {
    if (i % TUFTS_PER_FRAME === TUFTS_PER_FRAME - 1) yield;
    const random = (salt: number) => hash2(cellX * 1009 + i, cellZ * 9176 + i * 7, 200 + salt);
    const u = random(1);
    const v = random(2);
    const x = minX + u * CELL;
    const z = minZ + v * CELL;
    const gi = Math.min(Math.floor(u * (LATTICE - 1)), LATTICE - 2);
    const gj = Math.min(Math.floor(v * (LATTICE - 1)), LATTICE - 2);
    const at = (a: number, b: number) => distances[(gj + b) * LATTICE + gi + a]!;
    const s = u * (LATTICE - 1) - gi;
    const t = v * (LATTICE - 1) - gj;
    let road = lerp(lerp(at(0, 0), at(1, 0), s), lerp(at(0, 1), at(1, 1), s), t);
    if (road > STRIP) continue;
    // Right at the road, centimetres matter.
    if (road < clear + 1.5) road = ground.roadDistance(x, z);

    // The edge of the grass wanders, and the first plants stand sparsely in the gravel.
    const ragged = clear + 0.45 * random(3) ** 2 + 0.35 * (0.5 + fbm(x / 3, z / 3, 2));
    if (road < Math.max(ragged, clear)) continue;
    if (!surface(x, z, point)) return null;
    if (point.flatness < 0.72) continue;

    const turf = ground.biome.flora.turf(ground, x, point.y, z);
    if (turf.share < 1 && random(11) > turf.share) continue;
    const wood = ground.wood(x, z, point.y, point.flatness);
    const farmed = ground.farm(x, z, point.flatness, wood) * step(9, 15, road);
    // Little grows in the shade of a wood; fields have their own cover.
    const shade = wood * step(8, 14, road);
    if (random(4) < shade * 0.88 || random(5) < farmed * 0.9) continue;
    if (obstacles.blocked(x, z, 0.3)) continue;

    // Road crews mow the first metre or two.
    const mown = step(clear, clear + 1.7, road);
    const lush = 0.5 + fbm(x / 14, z / 14, 2);
    const size = lerp(0.42, 0.44 + 0.72 * lush, mown) * (0.72 + 0.56 * random(6)) * turf.height;
    const y =
      road < clear + 1.5
        ? Math.max(point.y, point.y + ROAD_CLEARANCE + vergeHeight(road, halfWidth))
        : point.y;
    // Flowers stand in drifts, mostly of one kind; tall grass goes to seed.
    const drift = fbm(x / 9 + 50, z / 9, 2);
    const bloom = mown > 0.4 ? lerp(0.02, turf.bloom, step(0, 0.2, drift)) : 0.012;
    const favourite = Math.floor(3 * hash2(Math.floor(x / 11), Math.floor(z / 11), 260));
    let kind = 0;
    if (random(7) < bloom) kind = 1 + (random(8) < 0.7 ? favourite : Math.floor(random(12) * 3));
    else if (random(8) < 0.16 * mown * step(0.35, 0.75, lush)) kind = SEEDING;
    const yaw = random(9) * Math.PI * 2;
    place.push(x - minX, y - 0.03, z - minZ, size);
    vary.push(Math.cos(yaw), Math.sin(yaw), random(10), kind);
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  return {
    place: new Float32Array(place),
    vary: new Float32Array(vary),
    count: place.length / 4,
    low,
    high,
  };
}

/** The share of tufts still standing at a distance. Matches the shader. */
function density(distance: number): number {
  return 1 - Math.sqrt(step(9, RANGE, distance)) * 0.98;
}

export function createGrass(
  ground: Ground,
  terrain: Terrain,
  obstacles: Obstacles,
  textures: WorldTextures,
  uniforms: PlantUniforms,
) {
  const object = new Group();
  object.name = 'grass';
  const tuft = createTuft();
  const material = createGrassMaterial(textures, ground.biome, ground.treeline, uniforms);
  const cells = new Map<string, { mesh: Mesh<InstancedBufferGeometry> | null; x: number; z: number; count: number }>();
  let complete = false;
  let filled = false;
  let job: { x: number; z: number; growing: ReturnType<typeof growTufts> } | null = null;

  function build(x: number, z: number, tufts: Tufts): void {
    let mesh = null;
    if (tufts.count > 0) {
      const geometry = shareGeometry(tuft);
      geometry.setAttribute('place', new InstancedBufferAttribute(tufts.place, 4));
      geometry.setAttribute('vary', new InstancedBufferAttribute(tufts.vary, 4));
      // Which part of the list a tuft is in, for thinning out.
      const order = new Float32Array(tufts.count).map((_, i) => i / tufts.count);
      geometry.setAttribute('order', new InstancedBufferAttribute(order, 1));
      geometry.instanceCount = tufts.count;
      geometry.boundingSphere = new Sphere(
        new Vector3(CELL / 2, (tufts.low + tufts.high) / 2, CELL / 2),
        Math.hypot(CELL, CELL, tufts.high - tufts.low) / 2 + 1,
      );
      mesh = new Mesh(geometry, material);
      mesh.position.set(x * CELL, 0, z * CELL);
      mesh.receiveShadow = true;
      object.add(mesh);
    }
    cells.set(`${x},${z}`, { mesh, x, z, count: tufts.count });
  }

  function drop(key: string): void {
    const cell = cells.get(key)!;
    if (cell.mesh) {
      object.remove(cell.mesh);
      cell.mesh.geometry.dispose();
    }
    cells.delete(key);
  }

  return {
    object,
    /** Whether nothing was missing in the last update. */
    ready: () => complete,
    update(camera: Vector3): void {
      const reach = RANGE + CELL;
      const cx = Math.floor(camera.x / CELL);
      const cz = Math.floor(camera.z / CELL);
      const n = Math.ceil(reach / CELL);
      const missing: { x: number; z: number; d: number }[] = [];
      for (let z = cz - n; z <= cz + n; z++) {
        for (let x = cx - n; x <= cx + n; x++) {
          if (cells.has(`${x},${z}`)) continue;
          const d = Math.hypot((x + 0.5) * CELL - camera.x, (z + 0.5) * CELL - camera.z);
          if (d < reach) missing.push({ x, z, d });
        }
      }
      missing.sort((a, b) => a.d - b.d);
      let left = missing.length;
      if (job && !missing.some(({ x, z }) => x === job!.x && z === job!.z)) job = null;
      const deadline = performance.now() + (filled ? 0 : FIRST_BUDGET_MS);
      const going = job;
      const queue = going ? [going, ...missing.filter(({ x, z }) => x !== going.x || z !== going.z)] : missing;
      // Riding brings about one new cell every few dozen frames; a jump brings all of them.
      planting: for (const { x, z } of queue) {
        job ??= { x, z, growing: growTufts(ground, obstacles, terrain.surface, x, z) };
        for (;;) {
          const step = job.growing.next();
          if (step.done) {
            job = null;
            if (!step.value) continue planting; // no ground there yet
            build(x, z, step.value);
            left--;
            if (performance.now() >= deadline) break planting;
            break;
          }
          if (performance.now() >= deadline) break planting;
        }
      }
      complete = left === 0;
      filled ||= complete;

      for (const [key, { mesh, x, z, count }] of cells) {
        const dx = Math.max(x * CELL - camera.x, 0, camera.x - (x + 1) * CELL);
        const dz = Math.max(z * CELL - camera.z, 0, camera.z - (z + 1) * CELL);
        const d = Math.hypot(dx, dz);
        if (d > RANGE + 2 * CELL) {
          drop(key);
          continue;
        }
        if (!mesh) continue;
        mesh.visible = d < RANGE;
        mesh.geometry.instanceCount = Math.max(1, Math.ceil(count * density(d)));
      }
    },
    dispose() {
      for (const key of [...cells.keys()]) drop(key);
      tuft.dispose();
      material.dispose();
    },
  };
}

/** A handful of blades, plus one stalk with a flower that only some tufts show. */
function createTuft(): BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  /** Height along the blade, and 1 on flowers, 0.5 on their stalks. */
  const blade: number[] = [];
  const index: number[] = [];
  const blades = 9;
  for (let i = 0; i < blades; i++) {
    const a = i * 2.39996;
    const r = 0.04 + 0.24 * hash2(i, 1, 300);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const height = 0.26 + 0.3 * hash2(i, 2, 300);
    const lean = 0.12 + 0.34 * hash2(i, 3, 300);
    const facing = a + (hash2(i, 4, 300) - 0.5) * 2;
    const wx = -Math.sin(facing) * 0.0135;
    const wz = Math.cos(facing) * 0.0135;
    const first = position.length / 3;
    // Two segments and a tip, bending outwards more towards the top.
    for (const [t, w] of [[0, 1], [0.55, 0.75], [1, 0]] as const) {
      const out = lean * t * t;
      const px = x + Math.cos(facing) * out;
      const pz = z + Math.sin(facing) * out;
      const py = height * t;
      const corners = w === 0 ? [0] : [-1, 1];
      for (const side of corners) {
        position.push(px + wx * w * side, py, pz + wz * w * side);
        normal.push(Math.cos(facing) * 0.35, 1, Math.sin(facing) * 0.35);
        blade.push(t, 0);
      }
    }
    index.push(first, first + 1, first + 2, first + 2, first + 1, first + 3, first + 2, first + 3, first + 4);
  }
  const stalk = position.length / 3;
  position.push(-0.006, 0, 0, 0.006, 0, 0, 0, 0.5, 0);
  normal.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  blade.push(0, 0.5, 0, 0.5, 1, 0.5);
  index.push(stalk, stalk + 1, stalk + 2);
  const flower = position.length / 3;
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    position.push(Math.cos(a) * 0.042, 0.5 + 0.012 * (k % 2), Math.sin(a) * 0.042);
    normal.push(0, 1, 0);
    blade.push(1, 1);
    if (k > 1) index.push(flower, flower + k - 1, flower + k);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute('blade', new BufferAttribute(new Float32Array(blade), 2));
  geometry.setIndex(index);
  return geometry;
}

function createGrassMaterial(
  textures: WorldTextures,
  { meadow }: Biome,
  treeline: number,
  uniforms: PlantUniforms,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0, side: DoubleSide });
  const place = attribute<'vec4'>('place', 'vec4');
  const vary = attribute<'vec4'>('vary', 'vec4');
  const blade = attribute<'vec2'>('blade', 'vec2');
  const order = attribute<'float'>('order', 'float');

  const root = modelWorldMatrix.mul(vec4(place.xyz, 1)).xyz as unknown as Vec3;
  const distance = length(root.sub(uniforms.viewer));
  // The same curve as `density`: each tuft shrinks away before its cell stops drawing it.
  const standing = float(1).sub(smoothstep(9, RANGE, distance).pow(0.5).mul(0.98));
  const grown = smoothstep(0, 0.12, standing.sub(order)).mul(place.w);
  // What remains is drawn wider, so a meadow keeps its cover and doesn't glitter.
  const wide = smoothstep(8, RANGE, distance).mul(2.2).add(1);
  const isFlower = blade.y.greaterThan(0.25).toFloat();
  const shown = isFlower.oneMinus().add(isFlower.mul(vary.w.greaterThan(0.5).toFloat()));

  // The same six corners make a flower lying flat or a narrow ear standing up.
  const seeding = vary.w.greaterThan(3.5);
  const isHead = blade.y.greaterThan(0.75);
  const g = seeding.and(isFlower.greaterThan(0.5)).select(
    isHead.select(
      vec3(positionGeometry.x.mul(0.36), positionGeometry.z.mul(2).add(0.74), 0),
      positionGeometry.mul(vec3(1, 1.42, 1)),
    ),
    positionGeometry,
  ).toVar();
  const scaled = vec3(g.x.mul(wide), g.y, g.z.mul(wide)).mul(grown).mul(shown);
  const turned = vec3(
    scaled.x.mul(vary.x).add(scaled.z.mul(vary.y)),
    scaled.y,
    scaled.z.mul(vary.x).sub(scaled.x.mul(vary.y)),
  );
  const phase = root.x.mul(0.35).add(root.z.mul(0.5)) as unknown as Float;
  const bend = blade.x.mul(blade.x).mul(grown).mul(0.075) as unknown as Float;
  material.positionNode = turned.add(place.xyz).add(sway(uniforms.time.mul(1.3) as unknown as Float, phase, bend));

  // Once per tuft, in the vertex shader.
  const base = varying(meadowColor(textures, meadow, treeline, root, true));
  const height = varying(blade.x);
  const tone = varying(vary.z);
  const straw = color(0xa39a5a);
  // Every few metres other grasses have the upper hand: bluish and dark, or yellow.
  const sort = varying(texture(textures.noise, root.xz.div(23)).level(float(1)).b.sub(0.5).mul(1.7).clamp(-0.5, 0.5));
  const sward = base.mul(mix(vec3(0.8, 0.95, 1.12), vec3(1.34, 1.18, 0.9), sort.add(0.5)));
  const green = mix(sward, straw, smoothstep(0.8, 1, tone).mul(0.6).add(height.mul(0.1)));
  const kind = varying(vary.w);
  const petals = kind.greaterThan(3.5).select(color(0xa8935c), kind
    .greaterThan(2.5)
    .select(
      color(meadow.flowers[2]),
      kind.greaterThan(1.5).select(color(meadow.flowers[1]), color(meadow.flowers[0])),
    ));
  const petal = varying(blade.y).greaterThan(0.75);
  // Little light reaches the foot of the blades.
  const blades = green.mul(height.mul(0.78).add(0.46)).mul(tone.mul(0.4).add(0.8));
  material.colorNode = petal.select(petals, blades) as unknown as Vec3;
  material.normalNode = toView(
    normalize(vec3(0, 1, 0).add(uniforms.toSun.mul(0.25))) as unknown as Vec3,
  );
  material.aoNode = height.mul(0.45).add(0.55);
  return material;
}
