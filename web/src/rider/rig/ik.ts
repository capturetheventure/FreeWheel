import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';

const axis = new Vector3();
const outward = new Vector3();

/**
 * The middle joint of a two-bone limb from `a` to `b`, bent toward `toward`.
 * If the limb can't reach, it comes out straight.
 */
export function bend(
  a: Vector3,
  b: Vector3,
  upper: number,
  lower: number,
  toward: Vector3,
  out: Vector3,
): Vector3 {
  axis.subVectors(b, a);
  const distance = Math.min(axis.length(), upper + lower);
  axis.normalize();
  const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
  const off = Math.sqrt(Math.max(upper * upper - along * along, 0));
  outward.copy(toward).addScaledVector(axis, -toward.dot(axis)).normalize();
  return out.copy(a).addScaledVector(axis, along).addScaledVector(outward, off);
}

/** Length of a two-bone limb whose joint is bent `flex` radians away from straight. */
export function limbReach(upper: number, lower: number, flex: number): number {
  return Math.sqrt(upper * upper + lower * lower + 2 * upper * lower * Math.cos(flex));
}

/** Radians the joint between two bones is bent away from straight. */
export function flexion(a: Vector3, joint: Vector3, b: Vector3): number {
  return axis.subVectors(joint, a).angleTo(outward.subVectors(b, joint));
}

const x = new Vector3();
const y = new Vector3();
const z = new Vector3();
const basis = new Matrix4();

/** A bone's orientation: local +y along `along`, local +z as near to `front` as that allows. */
export function aim(along: Vector3, front: Vector3, out: Quaternion): Quaternion {
  y.copy(along).normalize();
  z.copy(front).addScaledVector(y, -front.dot(y)).normalize();
  x.crossVectors(y, z);
  return out.setFromRotationMatrix(basis.makeBasis(x, y, z));
}
