import { Box3, BufferAttribute, BufferGeometry, IcosahedronGeometry, Vector3 } from 'three/webgpu';
import { cone, ellipsoid, solidDistance, type Group, type Primitive, type Solid } from '../../rider/figure/solid';
import { meshingSolid } from '../../rider/figure/surface';
import { indexAttribute } from '../../rider/mesh/builder';
import { clamp, mix, smoothstep } from '../noise';
import { BONES, createSkeleton, LENGTH, MODELLED, solve, type BoneName, type Skeleton } from './pose';

/**
 * The body of a kangaroo as one skin, made of soft solids melted together like the
 * rider's, in the stance `MODELLED`. `x` is to its left, `y` up, `z` forward; metres
 * of a large male. Attributes besides position and normal:
 *
 * - `bones`, `weights`: up to three bones that move a point, and how much.
 * - `coat`: how much of belly, dark paws, pale cheek and dark face it has, 0 to 1.
 * - `fur`: how much sky it sees, how far down the tail it is, whether it shines
 *   as eyes and nose do, and how much it turns with the head.
 */
export interface Detail {
  /** Side of the cells the skin is meshed with, metres. */
  cell: number;
  /** Nothing gets thinner than this: larger cells would tear it. */
  thinnest: number;
  /** Eyes, and ears with a hollow. */
  fine: boolean;
}

export const NEAR: Detail = { cell: 0.02, thinnest: 0.012, fine: true };
export const FAR: Detail = { cell: 0.045, thinnest: 0.026, fine: false };

/** Which bones may move a point that belongs to one. */
const NEXT_TO: Readonly<Record<BoneName, readonly BoneName[]>> = {
  pelvis: ['chest', 'thigh', 'tail1'], chest: ['pelvis', 'neck', 'arm'], neck: ['chest', 'head'], head: ['neck'], ears: [],
  thigh: ['pelvis', 'shank'], shank: ['thigh', 'foot'], foot: ['shank', 'toes'], toes: ['foot'],
  arm: ['chest', 'forearm'], forearm: ['arm', 'paw'], paw: ['forearm'],
  tail1: ['pelvis', 'tail2'], tail2: ['tail1', 'tail3'], tail3: ['tail2', 'tail4'], tail4: ['tail3'],
};
/** Over how much of a distance one bone takes over from the next, metres. */
const HANDOVER: Readonly<Record<BoneName, number>> = {
  pelvis: 0.1, chest: 0.1, neck: 0.07, head: 0.04, ears: 0.01, thigh: 0.1, shank: 0.05, foot: 0.035, toes: 0.025,
  arm: 0.06, forearm: 0.035, paw: 0.025, tail1: 0.08, tail2: 0.07, tail3: 0.06, tail4: 0.06,
};

export const modelled = (): Skeleton => solve({ ...MODELLED }, createSkeleton());

const X = new Vector3(1, 0, 0);

/** Places in the directions of a bone: so far along it, to its upper side, and to the animal's left. */
function placer(skeleton: Skeleton) {
  const on = (bone: BoneName, along: number, over = 0, x = 0): Vector3 => {
    const { z, y, angle } = skeleton[bone];
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return new Vector3(x, y + s * along + c * over, z + c * along - s * over);
  };
  const axes = (bone: BoneName, tilt = 0): [Vector3, Vector3, Vector3] => {
    const a = skeleton[bone].angle + tilt;
    return [new Vector3(0, Math.sin(a), Math.cos(a)), new Vector3(0, Math.cos(a), -Math.sin(a)), X];
  };
  return { on, axes };
}

/** The solid, and for each of its parts the bone it belongs to. `build` thickens the trunk. */
export function shapeOf(skeleton: Skeleton, build: number, thinnest: number): Solid {
  const { on, axes } = placer(skeleton);
  const index = (bone: BoneName) => BONES.indexOf(bone);
  const r = (radius: number) => Math.max(radius, thinnest);
  const part = (bone: BoneName, primitive: Primitive) => ({ bone: index(bone), primitive });
  const both = (make: (side: 1 | -1) => ReturnType<typeof part>[]) => [...make(1), ...make(-1)];
  const b = build;

  const trunk: Group = {
    name: 'trunk', softness: 0.09, join: 0.05,
    parts: [
      part('pelvis', ellipsoid(on('pelvis', 0.03, 0.0), axes('pelvis'), [0.2, 0.158 * b, 0.138 * b])),
      part('pelvis', ellipsoid(on('pelvis', 0.19, -0.055), axes('pelvis', -0.1), [0.19, 0.162 * b, 0.146 * b])),
      part('chest', ellipsoid(on('chest', 0.1, -0.025), axes('chest'), [0.18, 0.138 * b, 0.12 * b])),
      part('chest', ellipsoid(on('chest', 0.21, -0.03), axes('chest'), [0.1, 0.095 * b, 0.088 * b])),
      part('neck', cone(on('chest', 0.24, -0.005), on('neck', 0.09, 0), 0.092 * b, 0.066)),
      part('neck', cone(on('neck', 0.09, 0), on('head', 0.02, -0.006), 0.066, 0.052)),
    ],
  };
  // By itself, or it would swell where one of its parts meets the next.
  const tail: Group = {
    name: 'tail', softness: 0.012, join: 0.09,
    parts: [
      part('tail1', cone(on('pelvis', -0.07, 0.012), on('tail1', 0.1), 0.1 * b, 0.074 * b)),
      part('tail1', cone(on('tail1', 0.1), on('tail2', 0), 0.074 * b, 0.059)),
      part('tail2', cone(on('tail2', 0), on('tail3', 0), 0.059, 0.042)),
      part('tail3', cone(on('tail3', 0), on('tail4', 0), 0.042, r(0.03))),
      part('tail4', cone(on('tail4', 0), on('tail4', LENGTH.tail - 0.02), r(0.03), r(0.015))),
    ],
  };
  const head: Group = {
    name: 'head', softness: 0.03, join: 0.045,
    parts: [
      part('head', ellipsoid(on('head', 0.045, 0.012), axes('head'), [0.074, 0.05, 0.047])),
      part('head', cone(on('head', 0.075, 0.004), on('head', 0.178, -0.016), 0.04, r(0.024))),
      part('head', cone(on('head', 0.05, -0.026), on('head', 0.168, -0.034), 0.03, r(0.015))),
      part('head', ellipsoid(on('head', 0.192, -0.012), axes('head'), [0.018, r(0.016), r(0.018)])),
      ...both((side) => [part('head', ellipsoid(on('head', 0.07, -0.018, 0.024 * side), axes('head'), [0.045, 0.03, 0.022]))]),
    ],
  };
  const legs: Group = {
    name: 'legs', softness: 0.045, join: 0.075,
    parts: both((side) => {
      const [hip, knee, heel, toe] = [0.072 * b, 0.112 * b, 0.078, 0.082].map((x) => x * side) as [number, number, number, number];
      return [
        // The haunch: more of a wedge than a rod, widest behind.
        part('thigh', cone(on('thigh', 0, 0, hip), on('thigh', LENGTH.thigh, 0, knee), 0.112 * b, 0.052)),
        part('thigh', cone(on('thigh', 0.02, -0.05, hip), on('shank', 0.1, 0.012, mix(knee, heel, 0.2)), 0.095 * b, 0.05)),
        part('shank', cone(on('shank', 0, 0, knee), on('shank', 0.2, 0.004, mix(knee, heel, 0.45)), 0.053, 0.039)),
        part('shank', cone(on('shank', 0.2, 0.004, mix(knee, heel, 0.45)), on('shank', LENGTH.shank - 0.02, 0, heel), 0.039, r(0.021))),
        part('foot', cone(on('foot', -0.012, 0, heel), on('foot', 0.05, 0, heel), r(0.027), r(0.023))),
        part('foot', cone(on('foot', 0.05, 0, heel), on('foot', LENGTH.foot, 0, toe), r(0.023), r(0.024))),
        part('toes', cone(on('toes', 0, 0, toe), on('toes', LENGTH.toes - 0.012, -0.006, toe), r(0.023), r(0.011))),
        part('toes', cone(on('foot', LENGTH.foot - 0.03, 0, toe + 0.02 * side), on('toes', 0.05, -0.006, toe + 0.03 * side), r(0.014), r(0.009))),
      ];
    }),
  };
  const arms: Group = {
    name: 'arms', softness: 0.025, join: 0.06,
    parts: both((side) => {
      const [shoulder, elbow, wrist, tip] = [0.07 * b, 0.098 * b, 0.07, 0.058].map((x) => x * side) as [number, number, number, number];
      return [
        part('arm', cone(on('arm', -0.01, 0, shoulder), on('arm', LENGTH.arm, 0, elbow), 0.05, 0.031)),
        part('forearm', cone(on('forearm', 0, 0, elbow), on('forearm', LENGTH.forearm, 0, wrist), 0.031, r(0.0175))),
        part('paw', cone(on('paw', 0, 0, wrist), on('paw', 0.05, 0, mix(wrist, tip, 0.6)), r(0.019), r(0.02))),
        part('paw', cone(on('paw', 0.05, 0, mix(wrist, tip, 0.6)), on('paw', LENGTH.paw - 0.01, -0.008, tip), r(0.02), r(0.01))),
      ];
    }),
  };
  return { groups: [trunk, tail, legs, head, arms] };
}

class Skin {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly bones: number[] = [];
  readonly weights: number[] = [];
  readonly coat: number[] = [];
  readonly fur: number[] = [];
  readonly index: number[] = [];

  /** Adds triangles that move with one bone. */
  rigid(points: readonly Vector3[], normals: readonly Vector3[], index: readonly number[], bone: BoneName, coat: (at: number) => number[], fur: number[]): void {
    const first = this.position.length / 3;
    points.forEach((p, i) => {
      this.position.push(p.x, p.y, p.z);
      this.normal.push(...normals[i]!.toArray());
      this.bones.push(BONES.indexOf(bone), 0, 0);
      this.weights.push(1, 0, 0);
      this.coat.push(...coat(i));
      this.fur.push(...fur);
    });
    for (const i of index) this.index.push(first + i);
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    const put = (name: string, values: number[], size: number) => geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
    put('position', this.position, 3);
    put('normal', this.normal, 3);
    put('bones', this.bones, 3);
    put('weights', this.weights, 3);
    put('coat', this.coat, 4);
    put('fur', this.fur, 4);
    geometry.setIndex(indexAttribute(this.index, this.position.length / 3));
    return geometry;
  }
}

/** Takes a tenth of a second at the finest, so it can be interrupted. */
export function* growingKangaroo(build: number, { cell, thinnest, fine }: Detail): Generator<void, BufferGeometry> {
  const skeleton = modelled();
  const solid = shapeOf(skeleton, build, thinnest);
  const bounds = new Box3(new Vector3(-0.3, -0.04, -1.25), new Vector3(0.3, 1.32, 0.95));
  const { positions, normals, indices } = yield* meshingSolid(solid, bounds, cell);
  const skin = new Skin();
  for (const v of positions) skin.position.push(v);
  for (const v of normals) skin.normal.push(v);
  for (const i of indices) skin.index.push(i);

  const parts = solid.groups.flatMap((group) => group.parts);
  const nearest = new Float64Array(BONES.length);
  const [p, n] = [new Vector3(), new Vector3()];
  for (let i = 0; i < positions.length; i += 3) {
    if (i % 192 === 0) yield;
    p.fromArray(positions, i);
    n.fromArray(normals, i);
    nearest.fill(Infinity);
    for (const { bone, primitive } of parts) nearest[bone] = Math.min(nearest[bone]!, primitive.distance(p.x, p.y, p.z));
    const own = nearest.indexOf(Math.min(...nearest));
    const name = BONES[own]!;
    const movers = [[own, 1] as [number, number]];
    for (const other of NEXT_TO[name]) {
      const bone = BONES.indexOf(other);
      const over = Math.min(HANDOVER[name], HANDOVER[other]);
      const share = clamp(1 - (nearest[bone]! - nearest[own]!) / over, 0, 1);
      if (share > 0) movers.push([bone, share * share * (3 - 2 * share)]);
    }
    movers.sort((a, b) => b[1] - a[1]);
    movers.length = Math.min(movers.length, 3);
    const sum = movers.reduce((s, [, w]) => s + w, 0);
    for (let k = 0; k < 3; k++) {
      skin.bones.push(movers[k]?.[0] ?? 0);
      skin.weights.push((movers[k]?.[1] ?? 0) / sum);
    }
    const hidden = [0.05, 0.14].reduce((h, d, k) => h + (k === 0 ? 0.4 : 0.6) * clamp(1 - solidDistance(solid, p.x + n.x * d, p.y + n.y * d, p.z + n.z * d) / d - 0.06, 0, 1), 0);
    // Where bones share a place, so do their marks: no border runs along a joint.
    const marks = new Float64Array(7);
    for (const [bone, weight] of movers) markings(skeleton, BONES[bone]!, p, n).forEach((mark, k) => (marks[k]! += (mark * weight) / sum));
    const [belly, dark, cheek, face, tail, shine, turn] = marks as unknown as Marks;
    skin.coat.push(belly, dark, cheek, face);
    skin.fur.push(1 - 0.85 * hidden, tail, shine, turn);
  }
  addEars(skin, skeleton, fine);
  if (fine) addEyes(skin, skeleton);
  return skin.build();
}

const local = { along: 0, over: 0 };
function inBone(skeleton: Skeleton, bone: BoneName, p: Vector3): typeof local {
  const { z, y, angle } = skeleton[bone];
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  local.along = c * (p.z - z) + s * (p.y - y);
  local.over = -s * (p.z - z) + c * (p.y - y);
  return local;
}

/** Belly, dark, cheek, face, tail, shine and turn, as in the attributes `coat` and `fur`. */
type Marks = [number, number, number, number, number, number, number];

/** Which part of the coat a point has if it belongs to a bone. */
function markings(skeleton: Skeleton, bone: BoneName, p: Vector3, n: Vector3): Marks {
  let [belly, dark, cheek, face, tail, shine, turn] = [0, 0, 0, 0, 0, 0, 0];
  const { along, over } = inBone(skeleton, bone, p);
  /** How much a point looks towards the other leg or arm. */
  const inside = smoothstep(0.1, 0.75, -n.x * Math.sign(p.x));
  switch (bone) {
    case 'pelvis':
    case 'chest':
      belly = smoothstep(-0.06, -0.17, over) * smoothstep(0.3, -0.7, n.y);
      break;
    case 'neck':
      belly = 0.6 * smoothstep(-0.02, -0.08, over);
      turn = smoothstep(0.02, 0.2, along);
      break;
    case 'head': {
      turn = 1;
      face = smoothstep(-0.012, 0.012, over) * smoothstep(0.02, 0.07, along);
      cheek = smoothstep(0.004, -0.008, over) * smoothstep(-0.034, -0.02, over) * smoothstep(0.03, 0.06, along) * smoothstep(0.175, 0.14, along);
      belly = smoothstep(-0.03, -0.045, over);
      dark = smoothstep(0.188, 0.198, along) * smoothstep(-0.024, -0.012, over);
      shine = 0.35 * dark;
      break;
    }
    case 'thigh':
      belly = 0.7 * smoothstep(0.55, 0.95, -n.x * Math.sign(p.x)) * smoothstep(0.05, 0.2, along);
      break;
    case 'shank':
      belly = Math.max(0.75 * smoothstep(0.14, 0.38, along), 0.6 * inside * smoothstep(0, 0.15, along));
      break;
    case 'foot':
      belly = 0.6 * smoothstep(0.2, 0.05, along);
      dark = 0.8 * smoothstep(0.12, 0.27, along);
      break;
    case 'toes':
      dark = 1;
      break;
    case 'arm':
      belly = 0.6 * inside;
      break;
    case 'forearm':
      belly = Math.max(0.6 * smoothstep(0, 0.1, along), inside) * smoothstep(0.2, 0.15, along);
      dark = smoothstep(0.13, 0.2, along);
      break;
    case 'paw':
      dark = 1;
      break;
    default: {
      const down = (BONES.indexOf(bone) - BONES.indexOf('tail1') + along / LENGTH.tail) / 4;
      tail = smoothstep(0.12, 0.7, down);
      belly = 0.6 * smoothstep(0.1, -0.7, n.y) * (1 - down);
    }
  }
  return [belly, dark, cheek, face, tail, shine, turn];
}

/** Long upright leaves, hollow on the side that listens. */
function addEars(skin: Skin, skeleton: Skeleton, fine: boolean): void {
  const { angle } = skeleton.ears;
  const { on } = placer(skeleton);
  const [steps, across] = fine ? [9, 4] : [4, 2];
  const tall = 0.135;
  for (const side of [1, -1]) {
    // Up from the head, leaning back a little and outward.
    const up = new Vector3(side * 0.34, Math.sin(angle + 1.75), Math.cos(angle + 1.75)).normalize();
    const facing = new Vector3(side * 0.5, Math.sin(angle), Math.cos(angle));
    facing.addScaledVector(up, -facing.dot(up)).normalize();
    const wide = new Vector3().crossVectors(up, facing).normalize();
    const root = on('ears', 0, -0.012, 0.03 * side);
    for (const face of [1, -1]) {
      const points: Vector3[] = [];
      const normals: Vector3[] = [];
      const shares: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        // Narrow where it grows out of the head, widest below the middle, then a rounded point.
        const half = (fine ? 0.0275 : 0.031) * Math.sin(Math.PI * Math.min(0.16 + 0.84 * t ** 0.8, 0.995)) ** 0.75;
        for (let k = 0; k <= across; k++) {
          const s = (k / across) * 2 - 1;
          const hollow = 0.55 * half * s * s + 0.004 * face * (1 - s * s) * (fine ? 1 : 1.6) + 0.02 * t * t;
          points.push(root.clone().addScaledVector(up, t * tall).addScaledVector(wide, s * half).addScaledVector(facing, hollow));
          normals.push(facing.clone().addScaledVector(wide, -0.95 * s).normalize().multiplyScalar(face));
          shares.push(s);
        }
      }
      const index: number[] = [];
      for (let i = 0; i < steps; i++) {
        for (let k = 0; k < across; k++) {
          const a = i * (across + 1) + k;
          const quad = [a, a + 1, a + across + 1, a + across + 1, a + 1, a + across + 2];
          index.push(...(face > 0 ? quad : quad.reverse()));
        }
      }
      skin.rigid(points, normals, index, 'ears', (i) => (face > 0 ? [0.75 * (1 - 0.4 * Math.abs(shares[i]!)), 0, 0, 0.1] : [0, 0, 0, 0.45]), [face > 0 ? 0.62 : 1, 0, 0, 1]);
    }
  }
}

function addEyes(skin: Skin, skeleton: Skeleton): void {
  const { on } = placer(skeleton);
  const ball = new IcosahedronGeometry(1, 1).getAttribute('position');
  for (const side of [1, -1]) {
    const middle = on('head', 0.068, 0.017, 0.037 * side);
    const normals = Array.from({ length: ball.count }, (_, i) => new Vector3().fromBufferAttribute(ball, i));
    skin.rigid(normals.map((v) => v.clone().multiplyScalar(0.0115).add(middle)), normals, normals.map((_, i) => i), 'head', () => [0, 1, 0, 0], [1, 0, 1, 1]);
  }
}
