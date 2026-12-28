import { Vector3 } from 'three/webgpu';
import type { BodyMeasurements } from '../rig/body';
import type { Pose } from '../rig/pose';
import { localPoint, ramp, type Region } from './anatomy';

/**
 * How cloth lies on the body: a flat place for every point of it, as if it
 * were unpicked at the seams, and how much it creases there. Metres of a
 * rider of 1.80 m.
 */

/** Radius at which angles round each part are measured. */
export const GIRTH = { trunk: 0.13, arm: 0.046, thigh: 0.07, shin: 0.045 } as const;

const q = new Vector3();
const X = new Vector3();

/**
 * Place on the unpicked cloth: `u` round the part, `v` along it. On the trunk
 * u is 0 at the spine and grows to the right; on limbs it is 0 on the outer
 * side and grows to the front. It jumps from one end to the other at the
 * breastbone and on the inner side of limbs.
 */
export function clothPlace(
  body: BodyMeasurements,
  pose: Pose,
  region: Region,
  p: Vector3,
): [u: number, v: number] {
  const s = body.heightM / 1.8;
  if (region === 'trunk') {
    const from = pose.pelvis.position;
    const to = pose.neck.position;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const length = Math.hypot(dy, dz);
    const y = p.y - from.y;
    const z = p.z - from.z;
    const v = (y * dy + z * dz) / length;
    // The back is a bow: measure round its middle, not round the chord.
    const bow = 0.045 * s * Math.max(1 - (v / length - 0.45) ** 2 * 4, 0);
    const behind = (z * -dy + y * dz) / -length - bow * 0.6;
    return [Math.atan2(p.x, behind) * GIRTH.trunk, v / s];
  }
  const side = p.x >= 0 ? 'R' : 'L';
  const bone = `${region === 'arm' ? 'upperArm' : region}${side}` as const;
  localPoint(pose, bone, p, q);
  const outward = X.set(1, 0, 0).applyQuaternion(pose[bone].quaternion).x * p.x >= 0 ? q.x : -q.x;
  return [Math.atan2(q.z, outward) * GIRTH[region], q.y / s];
}

export interface Creases {
  /** Where on the pattern of folds this point is. */
  u: number;
  v: number;
  /** Depth of the folds that are always there, 1 being a full one. */
  still: number;
  /** Depth added as the thigh comes up to the belly. */
  hip: number;
}

const between = (x: number, lo: number, hi: number, edge: number) =>
  ramp((x - lo) / edge + 1) * ramp((hi - x) / edge + 1);
const rise = (x: number, lo: number, hi: number) => ramp((x - lo) / (hi - lo));

/** `inside` is how far the point lies from the edge of the garment it wears. */
export function creases(
  body: BodyMeasurements,
  region: Region,
  worn: 'jersey' | 'shorts' | 'socks',
  inside: number,
  p: Vector3,
  [u, v]: [number, number],
): Creases {
  const right = p.x >= 0;
  // Otherwise both arms and both legs would crease alike. The trunk is one piece.
  const from = right || region === 'trunk' ? 0 : 0.137;
  const edge = rise(inside, 0, 0.012);
  const middle = rise(Math.abs(p.x), 0, 0.04);
  if (region === 'trunk') {
    const angle = Math.abs(u) / GIRTH.trunk;
    const front = rise(angle, 1.7, 2.3);
    if (worn === 'shorts') {
      return { u: u + from, v, still: 0.08 + 0.12 * front, hip: 0.8 * middle * rise(angle, 1.2, 1.9) };
    }
    const flank = between(angle, 1.1, 1.9, 0.5) * between(v, 0.02, 0.3, 0.08);
    const armpit = between(angle, 0.95, 2.0, 0.45) * between(v, 0.32, 0.42, 0.07);
    const small = (1 - rise(angle, 0.9, 1.5)) * between(v, 0.17, 0.25, 0.04);
    const belly = front * between(v, 0.05, 0.27, 0.07);
    const collar = rise(v, 0.44, 0.5) * 0.25;
    return {
      // Pulled from the shoulders to the hips, folds climb towards the front.
      u: u + from,
      v: v - 0.42 * Math.sqrt(u * u + 0.0025),
      still: edge * Math.min(0.2 + 0.6 * flank + 0.75 * armpit + 0.38 * small + 0.8 * belly + collar, 1),
      hip: edge * middle * front * between(v, 0.03, 0.16, 0.08) * 0.6,
    };
  }
  if (region === 'arm') {
    const t = v / (body.upperArm / (body.heightM / 1.8));
    const inner = rise(Math.abs(u) / GIRTH.arm, 1.0, 2.4);
    return {
      u: u + from, v: v + 0.35 * u,
      still: edge * (0.3 + 0.55 * inner * (1 - rise(t, 0.45, 0.7)) + 0.12 * inner), hip: 0,
    };
  }
  if (region === 'thigh') {
    const angle = u / GIRTH.thigh; // forward at a quarter turn, behind at minus one
    const behind = between(angle, -2.2, -0.9, 0.5) * between(v, 0.03, 0.11, 0.05);
    const above = between(angle, 0.5, 2.7, 0.6) * (1 - rise(v, 0.07, 0.17));
    const inner = rise(Math.abs(angle), 2.1, 2.9);
    return {
      u: u + from, v: v - 0.25 * u,
      still: edge * (0.06 + 0.3 * behind + 0.14 * inner), hip: edge * above * 0.75,
    };
  }
  // Socks slacken above the shoe.
  return { u: u + from, v, still: edge * (0.06 + 0.4 * rise(v, 0.36, 0.42)), hip: 0 };
}
