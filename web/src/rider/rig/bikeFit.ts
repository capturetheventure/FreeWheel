import { Vector3 } from 'three/webgpu';
import type { BodyMeasurements } from './body';
import { limbReach } from './ik';

/**
 * Bike space, in metres: the bike faces -z, x is its right, y is up, and the
 * origin is on the ground midway between the wheels.
 */

export const WHEEL_RADIUS = 0.34;
/** Middle of the pedal, right of the centre line. */
export const PEDAL_OUT = 0.128;
/** Sole of the foot above the pedal axle: pedal, cleat and shoe sole. */
export const PEDAL_STACK = 0.013;
export const HANDLEBAR_HALF = 0.205;

const HEAD_ANGLE = rad(73);
const SEAT_ANGLE = rad(73.5);
const BB_DROP = 0.07;
const CHAINSTAY = 0.41;
const FORK_RAKE = 0.045;
const CROWN_CLEARANCE = 0.032;

/** How far the knee stays bent with the pedal at its farthest. */
const KNEE_FLEX_AT_BOTTOM = rad(33);

/** A bike sized to a body: the frame's joints and the three places it is touched. */
export interface BikeFit {
  crankLength: number;
  crank: Vector3;
  rearHub: Vector3;
  frontHub: Vector3;
  headTop: Vector3;
  headBottom: Vector3;
  /** Unit vector up the steering axis. */
  steerAxis: Vector3;
  /** Unit vector up the seat tube. */
  seatAxis: Vector3;
  seatCluster: Vector3;
  /** Top of the saddle, where it is sat on. */
  saddle: Vector3;
  /** Middle of the handlebar where the stem holds it. */
  bar: Vector3;
  /** Where the web of the right thumb lies on the hood; the left is mirrored. */
  hood: Vector3;
  /** Middle between the hip joints when seated. */
  hips: Vector3;
}

/** How far the toes point below the heel, in radians, over a turn of the crank (0 = pedal up). */
export function footPitch(phase: number): number {
  // Heel lowest pushing through the front, toes lowest pulling up the back.
  return rad(15) + rad(8) * Math.cos(phase - rad(235));
}

export function fitBike(body: BodyMeasurements): BikeFit {
  const s = body.heightM / 1.8;
  const crankLength = Math.min(Math.max(0.1725 + 0.05 * (body.heightM - 1.8), 0.16), 0.18);

  const crank = new Vector3(0, WHEEL_RADIUS - BB_DROP, 0);
  const rearHub = new Vector3(0, WHEEL_RADIUS, Math.sqrt(CHAINSTAY ** 2 - BB_DROP ** 2));
  const steerAxis = new Vector3(0, Math.sin(HEAD_ANGLE), Math.cos(HEAD_ANGLE));
  const seatAxis = new Vector3(0, Math.sin(SEAT_ANGLE), Math.cos(SEAT_ANGLE));

  const headTop = new Vector3(0, crank.y + 0.565 * s, crank.z - 0.388 * s ** 0.4);
  // Down the steering axis until the rake puts the hub at wheel height.
  const forward = new Vector3(0, Math.cos(HEAD_ANGLE), -Math.sin(HEAD_ANGLE));
  const toHub = (headTop.y + FORK_RAKE * forward.y - WHEEL_RADIUS) / steerAxis.y;
  const frontHub = headTop
    .clone()
    .addScaledVector(steerAxis, -toHub)
    .addScaledVector(forward, FORK_RAKE);
  const headBottom = headTop
    .clone()
    .addScaledVector(steerAxis, -(toHub - WHEEL_RADIUS - CROWN_CLEARANCE));
  const bar = headTop
    .clone()
    .addScaledVector(steerAxis, 0.035)
    .add(new Vector3(0, 0.004, -0.1 * s));
  const hood = bar.clone().add(new Vector3(HANDLEBAR_HALF, 0.036, -0.112));

  // Raise the saddle until the leg is as straight as it should get.
  const reach = limbReach(body.thigh, body.shin, KNEE_FLEX_AT_BOTTOM);
  const hipsFor = (height: number) =>
    crank
      .clone()
      .addScaledVector(seatAxis, height)
      .add(new Vector3(0, 0.044 * body.heightM, -0.012 * s));
  let low = 0.3;
  let high = 1.2;
  for (let i = 0; i < 30; i++) {
    const height = (low + high) / 2;
    if (longestReach(hipsFor(height), crank, crankLength, body) > reach) high = height;
    else low = height;
  }
  const saddle = crank.clone().addScaledVector(seatAxis, low);
  const hips = hipsFor(low);
  const seatCluster = crank
    .clone()
    .addScaledVector(seatAxis, Math.min(0.49 * s, low - 0.12));

  // Until now z was measured from the crank; put the origin between the wheels.
  const shift = -(rearHub.z + frontHub.z) / 2;
  for (const p of [crank, rearHub, frontHub, headTop, headBottom, bar, hood, saddle, hips, seatCluster]) {
    p.z += shift;
  }
  return {
    crankLength, crank, rearHub, frontHub, headTop, headBottom, steerAxis, seatAxis,
    seatCluster, saddle, bar, hood, hips,
  };
}

/** The farthest the ankle gets from the hip in one turn of the crank. */
function longestReach(
  hips: Vector3,
  crank: Vector3,
  crankLength: number,
  body: BodyMeasurements,
): number {
  let longest = 0;
  const ankle = new Vector3();
  for (let i = 0; i < 72; i++) {
    const phase = (i / 72) * 2 * Math.PI;
    ankle.set(
      PEDAL_OUT - body.hipHalf,
      crank.y + Math.cos(phase) * crankLength,
      crank.z - Math.sin(phase) * crankLength,
    );
    addAnkleOffset(ankle, footPitch(phase), body);
    longest = Math.max(longest, Math.hypot(ankle.x, ankle.y - hips.y, ankle.z - hips.z));
  }
  return longest;
}

/** Moves a point from the pedal axle to the ankle of a foot standing on it. */
function addAnkleOffset(point: Vector3, pitch: number, body: BodyMeasurements): void {
  const up = body.ankleUp + PEDAL_STACK;
  const back = body.ankleBack;
  point.y += up * Math.cos(pitch) + back * Math.sin(pitch);
  point.z += back * Math.cos(pitch) - up * Math.sin(pitch);
}

export function rad(degrees: number): number {
  return (degrees * Math.PI) / 180;
}
