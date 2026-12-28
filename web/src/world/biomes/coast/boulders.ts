import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicNodeMaterial, type Renderer } from 'three/webgpu';
import type { Ground } from '../../ground';
import { clamp, mix, noise3, randomStream, smoothstep } from '../../noise';
import { SHADOW_LAYERS } from '../../shadows';
import type { WorldTextures } from '../../textures';
import { release } from '../alpine/crags';
import type { Part } from '../biome';
import { createGraniteMaterial } from './granite';
import type { CoastLand } from './land';
import { placeRocks, type Rock } from './rocks';

/**
 * The surface of a granite body. It starts as an ellipsoid. Granite breaks along
 * level faces and then weathers until its edges are round, so a few planes cut
 * it, softly; joints run through it as narrow clefts, thin sheets have come off
 * its skin in places, and rock that hangs over is hollowed out.
 */
export interface Body {
  /** x and z from the middle of the rock, y as it is. */
  position: Float32Array;
  normal: Int8Array;
  /** How much sky it sees, how far up it is, a number for its colour, how close to a joint. */
  relief: Uint8Array;
  index: Uint32Array;
}

/** Of a sphere, in latitude, what is drawn: the rest is always under ground. */
const FROM = -0.72;

export function shape(rock: Rock): Body {
  const { long, wide, tall, seed, kind, tilt } = rock;
  const random = randomStream(seed);
  const size = (long + wide) / 2;
  // Metres between two points of it.
  const pitch = Math.max(clamp(size * 0.085, 0.3, 1.5), Math.min(rock.far * 0.008, size * 0.3));
  const around = Math.round(clamp((2 * Math.PI * size) / pitch, 12, 220));
  const rings = Math.round(clamp(((Math.PI / 2 - FROM) * (size + tall) * 0.5) / pitch, 6, 72));
  const flat = kind !== 'boulder';

  const planes = Array.from({ length: flat ? 3 : 4 }, () => {
    const a = random() * Math.PI * 2;
    const up = flat ? 0.1 + 0.5 * random() : random() * 1.2 - 0.35;
    const l = Math.hypot(1, up);
    return { x: Math.cos(a) / l, y: up / l, z: Math.sin(a) / l, out: mix(flat ? 0.72 : 0.66, 0.96, random()) };
  });
  const joints = Array.from({ length: size > 7 ? 2 + Math.floor(random() * 3) : random() < 0.45 ? 1 : 0 }, (_, i) => {
    const a = i % 2 === 0 ? random() * 0.5 + 1.2 : random() * Math.PI;
    return {
      x: Math.cos(a), z: Math.sin(a), lean: (random() - 0.5) * 0.5, at: (random() - 0.5) * 1.1,
      wide: mix(0.35, 0.9, random()) * clamp(size / 12, 0.5, 1.7), deep: clamp(size * 0.13, 0.3, 3.2) * mix(0.6, 1.2, random()),
    };
  });
  const hollow = kind === 'islet' && random() < 0.75
    ? { a: random() * Math.PI * 2, up: mix(0.2, 0.36, random()), wide: mix(0.16, 0.26, random()), deep: mix(0.2, 0.34, random()) * wide }
    : null;

  const count = around * rings + 1;
  const position = new Float32Array(count * 3);
  const sky = new Float32Array(count);
  const seam = new Float32Array(count);
  const [ct, st, cl, sl] = [Math.cos(rock.turn), Math.sin(rock.turn), Math.cos(tilt), Math.sin(tilt)];
  // How big the bumps are does not depend on how big the rock is.
  const grain = clamp(size / 9, 0.6, 3.2);

  const put = (v: number, latitude: number, turn: number) => {
    const [cy, sy] = [Math.cos(latitude), Math.sin(latitude)];
    const [dx, dz] = [cy * Math.cos(turn), cy * Math.sin(turn)];
    // Fuller than an ellipsoid at its shoulders.
    let r = 1 / (Math.abs(dx) ** 2.5 + Math.abs(dz) ** 2.5 + Math.abs(sy) ** 2.3) ** 0.42;
    r *= 1 + 0.17 * noise3(dx * 1.3 + seed, sy * 1.3, dz * 1.3) + 0.055 * noise3(dx * 3.1, sy * 3.1 + seed, dz * 3.1);
    for (const p of planes) {
      const towards = dx * p.x + sy * p.y + dz * p.z;
      if (towards > 0.05) r = softMin(r, p.out / towards, 0.09);
    }
    let [x, y, z] = [dx * r * long, sy * r * tall, dz * r * wide];
    let open = 1;
    let near = 0;
    let inward = 0;
    for (const j of joints) {
      const d = Math.abs(x * j.x + z * j.z + y * j.lean - j.at * size + 1.3 * grain * 0.5 * noise3(x / 9, y / 9, z / 9 + seed));
      const cleft = Math.exp(-((d / j.wide) ** 1.5));
      inward += cleft * j.deep;
      open *= 1 - 0.8 * cleft;
      near = Math.max(near, Math.exp(-d / (j.wide * 2.6)));
    }
    // Sheets of the skin that have come off end in a low step.
    const peeled = noise3(x / (6 * grain) + seed * 0.3, y / (3 * grain), z / (6 * grain));
    inward += clamp(size * 0.018, 0.04, 0.42) * smoothstep(0.1, 0.17, peeled);
    near = Math.max(near, 0.45 * smoothstep(0.06, 0.12, peeled) * smoothstep(0.24, 0.16, peeled));
    inward -= 0.05 * grain * noise3(x / 1.9, y / 1.9 + seed, z / 1.9);
    if (hollow) {
      const da = Math.atan2(Math.sin(turn - hollow.a), Math.cos(turn - hollow.a));
      const inside = smoothstep(1, 0.55, Math.hypot(da / hollow.wide, (sy - hollow.up) / 0.15));
      inward += inside * hollow.deep;
      open *= 1 - 0.85 * inside;
    }
    const l = Math.hypot(x, y, z) || 1;
    const keep = Math.max(1 - inward / l, 0.3);
    [x, y, z] = [x * keep, y * keep, z * keep];
    const [tx, ty] = [x * cl - y * sl, x * sl + y * cl];
    position[v * 3] = tx * ct - z * st;
    position[v * 3 + 1] = rock.y + ty;
    position[v * 3 + 2] = tx * st + z * ct;
    // The underside sees less of the sky.
    sky[v] = open * mix(0.4, 1, smoothstep(-0.35, 0.35, sy));
    seam[v] = near;
  };
  for (let j = 0; j < rings; j++) {
    const latitude = mix(FROM, Math.PI / 2, j / rings);
    for (let k = 0; k < around; k++) put(j * around + k, latitude, (k / around) * Math.PI * 2);
  }
  put(count - 1, Math.PI / 2, 0);

  const index = new Uint32Array((rings - 1) * around * 6 + around * 3);
  let n = 0;
  for (let j = 0; j + 1 < rings; j++) {
    for (let k = 0; k < around; k++) {
      const next = (k + 1) % around;
      const [a, b, c, d] = [j * around + k, j * around + next, (j + 1) * around + k, (j + 1) * around + next];
      index.set([a, c, b, b, c, d], n);
      n += 6;
    }
  }
  for (let k = 0; k < around; k++) {
    index.set([(rings - 1) * around + k, count - 1, (rings - 1) * around + ((k + 1) % around)], n);
    n += 3;
  }

  const sums = new Float32Array(count * 3);
  for (let f = 0; f < n; f += 3) {
    const [a, b, c] = [index[f]! * 3, index[f + 1]! * 3, index[f + 2]! * 3];
    const [ux, uy, uz] = [position[b]! - position[a]!, position[b + 1]! - position[a + 1]!, position[b + 2]! - position[a + 2]!];
    const [vx, vy, vz] = [position[c]! - position[a]!, position[c + 1]! - position[a + 1]!, position[c + 2]! - position[a + 2]!];
    const [mx, my, mz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const p of [a, b, c]) {
      sums[p]! += mx;
      sums[p + 1]! += my;
      sums[p + 2]! += mz;
    }
  }
  const normal = new Int8Array(count * 4);
  const relief = new Uint8Array(count * 4);
  const tone = 255 * randomStream(seed + 3)();
  for (let v = 0; v < count; v++) {
    const l = Math.hypot(sums[v * 3]!, sums[v * 3 + 1]!, sums[v * 3 + 2]!) || 1;
    for (let c = 0; c < 3; c++) normal[v * 4 + c] = Math.round((sums[v * 3 + c]! / l) * 127);
    relief[v * 4] = 255 * clamp(sky[v]!, 0, 1);
    relief[v * 4 + 1] = 255 * clamp((position[v * 3 + 1]! - rock.y) / tall, 0, 1);
    relief[v * 4 + 2] = tone;
    relief[v * 4 + 3] = 255 * clamp(seam[v]!, 0, 1);
  }
  return { position, normal, relief, index };
}

function softMin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

/** Rocks are drawn in squares of this size. */
const SQUARE = 320;

export function* createRocks(ground: Ground, textures: WorldTextures, box: readonly [number, number, number, number]): Generator<void, Part> {
  const land = ground.land as CoastLand;
  const object = new Group();
  object.name = 'granite';
  const material = createGraniteMaterial(textures, land.shore.level);
  const shade = new MeshBasicNodeMaterial();
  const geometries: BufferGeometry[] = [];
  let held: BufferGeometry[] = [];
  const dispose = () => {
    for (const geometry of geometries) geometry.dispose();
    material.dispose();
    shade.dispose();
  };
  let complete = false;
  try {
    const squares = new Map<string, Rock[]>();
    for (const rock of yield* placeRocks(ground, land, box)) {
      const key = `${Math.floor(rock.x / SQUARE)},${Math.floor(rock.z / SQUARE)}`;
      const square = squares.get(key);
      if (square) square.push(rock);
      else squares.set(key, [rock]);
    }
    for (const [key, rocks] of squares) {
      const [x, z] = key.split(',').map((n) => Number(n) * SQUARE) as [number, number];
      const bodies: Body[] = [];
      for (const rock of rocks) {
        bodies.push(shape(rock));
        yield;
      }
      const geometry = joined(rocks, bodies, x, z);
      geometries.push(geometry);
      held.push(geometry);
      add(geometry, x, z);
      yield;
    }
    complete = true;
  } finally {
    if (!complete) dispose();
  }
  return { object, dispose };

  function letGo(renderer: unknown): void {
    if (!complete || held.length === 0) return;
    held = held.filter((geometry) => !release(renderer as Renderer, geometry));
  }

  function add(geometry: BufferGeometry, x: number, z: number): void {
    const seen = new Mesh<BufferGeometry, typeof material | typeof shade>(geometry, material);
    seen.receiveShadow = true;
    const meshes = [seen];
    for (const layer of [SHADOW_LAYERS.near, SHADOW_LAYERS.middle, SHADOW_LAYERS.far]) {
      const caster = new Mesh<BufferGeometry, typeof material | typeof shade>(geometry, shade);
      caster.castShadow = true;
      caster.layers.set(layer);
      meshes.push(caster);
    }
    for (const mesh of meshes) {
      mesh.position.set(x, 0, z);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.onAfterRender = letGo;
      object.add(mesh);
    }
  }
}

function joined(rocks: readonly Rock[], bodies: readonly Body[], x: number, z: number): BufferGeometry {
  const points = bodies.reduce((sum, { position }) => sum + position.length / 3, 0);
  const corners = bodies.reduce((sum, { index }) => sum + index.length, 0);
  const position = new Float32Array(points * 3);
  const normal = new Int8Array(points * 4);
  const relief = new Uint8Array(points * 4);
  const index = new Uint32Array(corners);
  let [p, n] = [0, 0];
  bodies.forEach((body, i) => {
    const [dx, dz] = [rocks[i]!.x - x, rocks[i]!.z - z];
    for (let v = 0; v < body.position.length; v += 3) {
      position[p * 3 + v] = body.position[v]! + dx;
      position[p * 3 + v + 1] = body.position[v + 1]!;
      position[p * 3 + v + 2] = body.position[v + 2]! + dz;
    }
    normal.set(body.normal, p * 4);
    relief.set(body.relief, p * 4);
    for (let k = 0; k < body.index.length; k++) index[n + k] = body.index[k]! + p;
    p += body.position.length / 3;
    n += body.index.length;
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 4, true));
  geometry.setAttribute('relief', new BufferAttribute(relief, 4, true));
  geometry.setIndex(new BufferAttribute(index, 1));
  // Culling asks for it when the numbers may be gone.
  geometry.computeBoundingSphere();
  return geometry;
}
