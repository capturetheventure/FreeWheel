import { BufferAttribute, BufferGeometry, FrontSide, Group, Mesh, MeshBasicNodeMaterial, type Renderer } from 'three/webgpu';
import type { Ground } from '../../ground';
import { clamp, mix, noise2, smoothstep } from '../../noise';
import { SHADOW_LAYERS } from '../../shadows';
import type { WorldTextures } from '../../textures';
import { release } from '../alpine/crags';
import type { Part } from '../biome';
import { insideOf, outline, type Dome } from './formations';
import { createSandstoneMaterial } from './sandstone';

/**
 * The surface of a dome: rings round it, from below the ground up over its
 * shoulder to its top, pushed in where water has worn furrows down its flanks.
 * Unlike the broken walls of the mountains it is one smooth skin, so it needs no
 * grid of its inside, and every point of it is where it is needed.
 */
export interface Skin {
  /** Relative to the middle of the dome, at height 0. */
  position: Float32Array;
  /** Four bytes each, the last unused. */
  normal: Int8Array;
  /** How much sky it sees; how far up the dome; a number for its bulge; how close to the ground. */
  relief: Uint8Array;
  index: Uint32Array;
}

/** How far it goes on below the lowest ground at its foot. */
export const ROOTS = 60;
/** Rings below the ground. */
const BELOW = 2;

/** `yield`s now and then. `others` are the domes that stand close to it. */
export function* shape(dome: Dome, base: number, others: readonly Dome[] = []): Generator<void, Skin> {
  const { long, wide, tall, seed, range } = dome;
  const size = clamp(Math.max(long, wide) / 450, 0.42, 1.15);
  const around = Math.round(clamp(Math.PI * (long + wide) / (range ? 26 : 6.5), 120, range ? 360 : 520));
  const rings = range ? 15 : Math.round(clamp(tall / 4.2, 34, 72));
  const [ct, st] = [Math.cos(dome.turn), Math.sin(dome.turn)];
  const count = around * rings + 1;
  const position = new Float32Array(count * 3);
  const sky = new Float32Array(count);
  const tone = new Float32Array(count);

  for (let k = 0; k < around; k++) {
    if (k % 24 === 23) yield;
    const a = (k / around) * Math.PI * 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const edge = outline(dome, c, s);
    const [u, v] = [c * long * edge, s * wide * edge];
    const [ox, oz] = [u * ct - v * st, u * st + v * ct];
    const reach = Math.hypot(ox, oz);
    const [nx, nz] = [ox / reach, oz / reach];
    // The foot, from which lines go straight up.
    const [fx, fz] = [dome.x + ox, dome.z + oz];
    // Some sides are walls, others lean back.
    const steep = 2.7 + 1.5 * (0.5 + 0.5 * noise2(c * 1.7 + seed, s * 1.7));
    for (let j = 0; j < rings; j++) {
      const at = j * around + k;
      const turned = (Math.max(j - BELOW, 0) / (rings - BELOW)) * (Math.PI / 2);
      let share = Math.cos(turned) ** (2 / steep);
      let up = Math.sin(turned) ** 1.12;
      let push = 0;
      let open = 1;
      if (range) {
        // A slope of rubble, a cliff, and a level top.
        const t = (j - BELOW) / (rings - BELOW);
        share = j < BELOW ? 1 : t < 0.5 ? mix(1, 0.62, t / 0.5) : t < 0.7 ? mix(0.62, 0.55, (t - 0.5) / 0.2) : mix(0.55, 0, (t - 0.7) / 0.3);
        up = j < BELOW ? 0 : t < 0.5 ? 0.52 * (t / 0.5) ** 1.3 : t < 0.7 ? mix(0.52, 1, (t - 0.5) / 0.2) : 1;
        push = -wide * 0.16 * Math.abs(noise2(fx / 170, fz / 170)) * (1 - t);
        up *= 1 - 0.18 * Math.max(noise2(fx / 700, fz / 700), 0);
      } else {
        const y = up * tall;
        const flank = smoothstep(0.2, 0.8, share);
        // Rounded bulges that meet in sharp furrows, where noise goes through 0.
        const bend = y / 520;
        const great = Math.abs(noise2(fx / (230 * size) + bend * 0.5, fz / (230 * size) + seed * 0.7 - bend * 0.3));
        const large = Math.abs(noise2(fx / (92 * size) - bend, fz / (92 * size) + seed));
        const small = Math.abs(noise2(fx / (37 * size) - bend * 1.6, fz / (37 * size) + seed * 1.7));
        const fold = Math.min((large * 2.4) ** 0.55, 1);
        const cleft = Math.min((great * 2.6) ** 0.6, 1);
        const crease = Math.min((small * 2.4) ** 0.6, 1);
        // Water gathers on the way down.
        const worn = 0.35 + 0.65 * smoothstep(1, 0.5, up);
        push = -(1 - cleft) * 78 * size * worn - (1 - fold) * 30 * size * worn - (1 - crease) * 6 * size;
        push += 17 * size * noise2(fx / 210 + 3, y / 85 + seed);
        // Hollows, mostly low down, where the rock flakes off from inside.
        const hollow = smoothstep(0.3, 0.62, noise2(fx / 24 + fz / 24, y / 15 + seed)) * smoothstep(0.62, 0.3, up) * smoothstep(0.0, 0.07, up)
          * smoothstep(-0.1, 0.3, noise2(fx / 190 + 8, fz / 190));
        push -= hollow * 11 * size;
        push *= flank;
        open = mix(1, mix(0.24, 1, cleft) * mix(0.45, 1, fold) * mix(0.8, 1, crease), flank * (0.45 + 0.55 * worn)) * (1 - 0.78 * hollow);
        // The top is never level.
        up *= 1 + 0.09 * noise2((dome.x + ox * share) / 190, (dome.z + oz * share) / 190 + seed);
        up -= ((1 - cleft) * 0.2 + (1 - fold) * 0.06) * smoothstep(0.35, 0.8, up) * smoothstep(0.05, 0.6, share);
        tone[at] = 0.5 + 0.5 * noise2(fx / 105 + 40, fz / 105);
      }
      const out = Math.max(1 + push / reach, 0.3) * share;
      position[at * 3] = ox * out;
      position[at * 3 + 1] = j < BELOW ? base - ROOTS * (1 - j / BELOW) : base + up * tall;
      position[at * 3 + 2] = oz * out;
      if (j < BELOW) {
        position[at * 3] = ox + nx * 3;
        position[at * 3 + 2] = oz + nz * 3;
      }
      // A cleft between two domes hardly sees the sky.
      for (const other of others) {
        const near = insideOf(other, dome.x + position[at * 3]!, dome.z + position[at * 3 + 2]!);
        open *= 1 - 0.65 * smoothstep(-55 * size, 5, near) * smoothstep(other.tall * 1.05, other.tall * 0.5, up * tall);
      }
      sky[at] = open;
    }
  }
  const top = count - 1;
  let sum = 0;
  for (let k = 0; k < around; k++) sum += position[((rings - 1) * around + k) * 3 + 1]!;
  position[top * 3 + 1] = sum / around;
  sky[top] = 1;
  tone[top] = 0.5;
  yield;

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
    index.set([(rings - 1) * around + k, top, (rings - 1) * around + ((k + 1) % around)], n);
    n += 3;
  }
  yield;

  const normals = new Float32Array(count * 3);
  for (let f = 0; f < n; f += 3) {
    const [a, b, c] = [index[f]! * 3, index[f + 1]! * 3, index[f + 2]! * 3];
    const [ux, uy, uz] = [position[b]! - position[a]!, position[b + 1]! - position[a + 1]!, position[b + 2]! - position[a + 2]!];
    const [vx, vy, vz] = [position[c]! - position[a]!, position[c + 1]! - position[a + 1]!, position[c + 2]! - position[a + 2]!];
    const [mx, my, mz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const p of [a, b, c]) {
      normals[p]! += mx;
      normals[p + 1]! += my;
      normals[p + 2]! += mz;
    }
  }
  yield;
  const normal = new Int8Array(count * 4);
  const relief = new Uint8Array(count * 4);
  for (let v = 0; v < count; v++) {
    const l = Math.hypot(normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!) || 1;
    for (let c = 0; c < 3; c++) normal[v * 4 + c] = Math.round((normals[v * 3 + c]! / l) * 127);
    const up = position[v * 3 + 1]! - base;
    relief[v * 4] = 255 * clamp(sky[v]!, 0, 1);
    relief[v * 4 + 1] = 255 * clamp(up / tall, 0, 1);
    relief[v * 4 + 2] = 255 * clamp(tone[v]!, 0, 1);
    relief[v * 4 + 3] = 255 * smoothstep(26, 0, up);
  }
  return { position, normal, relief, index };
}

export function* createDomes(ground: Ground, domes: readonly Dome[], textures: WorldTextures): Generator<void, Part> {
  const object = new Group();
  object.name = 'domes';
  const material = createSandstoneMaterial(textures);
  // Its sunlit side throws the shadow: from the far one a strip along the foot would stay lit.
  const shade = new MeshBasicNodeMaterial({ shadowSide: FrontSide });
  const geometries: BufferGeometry[] = [];
  let held: BufferGeometry[] = [];
  const dispose = () => {
    for (const geometry of geometries) geometry.dispose();
    material.dispose();
    shade.dispose();
  };
  let complete = false;
  try {
    for (const dome of domes) {
      const others = domes.filter((o) => o !== dome && !o.range && !dome.range && Math.hypot(o.x - dome.x, o.z - dome.z) < (o.long + dome.long) * 1.4);
      const geometry = geometryOf(yield* shape(dome, footOf(dome, ground), others));
      geometries.push(geometry);
      held.push(geometry);
      add(dome, geometry);
      yield;
    }
    complete = true;
  } finally {
    if (!complete) dispose();
  }
  return { object, dispose };

  /** Of all of them, since one behind the rider may not be drawn for a long time. */
  function letGo(renderer: unknown): void {
    if (!complete || held.length === 0) return;
    held = held.filter((geometry) => !release(renderer as Renderer, geometry));
  }

  function add(dome: Dome, geometry: BufferGeometry): void {
    const meshes = [new Mesh<BufferGeometry, typeof material | typeof shade>(geometry, material)];
    meshes[0]!.receiveShadow = true;
    if (!dome.range) {
      const caster = new Mesh<BufferGeometry, typeof material | typeof shade>(geometry, shade);
      caster.castShadow = true;
      caster.layers.set(SHADOW_LAYERS.hills);
      meshes.push(caster);
    }
    for (const mesh of meshes) {
      mesh.position.set(dome.x, 0, dome.z);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.onAfterRender = letGo;
      object.add(mesh);
    }
  }
}

/** The lowest ground round a dome. */
export function footOf(dome: Dome, ground: Pick<Ground, 'height'>): number {
  let low = Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const [u, v] = [Math.cos(a) * dome.long, Math.sin(a) * dome.wide];
    const [c, s] = [Math.cos(dome.turn), Math.sin(dome.turn)];
    low = Math.min(low, ground.height(dome.x + u * c - v * s, dome.z + u * s + v * c));
  }
  return low;
}

function geometryOf({ position, normal, relief, index }: Skin): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 4, true));
  geometry.setAttribute('relief', new BufferAttribute(relief, 4, true));
  geometry.setIndex(new BufferAttribute(index, 1));
  // Culling asks for it when the numbers may be gone.
  geometry.computeBoundingSphere();
  return geometry;
}
