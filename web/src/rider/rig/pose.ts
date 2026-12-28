import { Quaternion, Vector3 } from 'three/webgpu';
import { footPitch, PEDAL_OUT, PEDAL_STACK, rad, type BikeFit } from './bikeFit';
import type { BodyMeasurements } from './body';
import { aim, bend, limbReach } from './ik';
import { clamp } from './smooth';

/** The bones that are animated, parents before children. */
export const BONES = [
  'pelvis', 'abdomen', 'chest', 'neck', 'head',
  'upperArmL', 'forearmL', 'handL', 'upperArmR', 'forearmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
] as const;
export type BoneName = (typeof BONES)[number];

/**
 * One bone in bike space (before the bike leans): `position` is its joint
 * nearest the body, local +y runs along the bone, and local +z is the
 * - face side for the pelvis, abdomen, chest, neck and head,
 * - kneecap side for the thigh and shin,
 * - elbow-point side for the upper arm and forearm,
 * - back of the hand, and upper side of the foot (whose +y runs along the sole).
 */
export interface BonePose {
  position: Vector3;
  quaternion: Quaternion;
}
export type Pose = Record<BoneName, BonePose>;

export function createPose(): Pose {
  return Object.fromEntries(
    BONES.map((name) => [name, { position: new Vector3(), quaternion: new Quaternion() }]),
  ) as Pose;
}

/** Where one hand is. All 0 is on the brake hood; the others go from 0 to 1. */
export interface Grip {
  /** On the flat of the bar beside the stem, or down in the drops. Never both. */
  tops: number;
  drops: number;
  /** Off the bar, hanging beside the body. */
  off: number;
  /** A loose wrist flicked in and out, radians. Only seen while the hand is off. */
  flick: number;
}

/** What the rider is doing. Angles in radians. */
export interface PoseInput {
  /** Each pedal's place in its turn: 0 up, a quarter turn forward, half a turn down. */
  phaseL: number;
  phaseR: number;
  /** 0 seated, 1 out of the saddle. */
  standing: number;
  /** 0 relaxed, 1 low over the bars. */
  crouch: number;
  /** -1 pushed back on a descent, 1 forward on the saddle on a climb. */
  shift: number;
  /** How far the body moves with the pedal stroke, 0 to about 1.2. */
  effort: number;
  /** Bike tipped under the rider, about the tyres; positive to the rider's left. */
  bikeRoll: number;
  /** Handlebar turned; positive to the right. */
  steer: number;
  /** -1 breathed out, 1 breathed in. */
  breath: number;
  /** Trunk drifting to the right over the bike, in metres of a 1.80 m rider. */
  sway: number;
  /** Seat moved to the right on the saddle, in the same metres, and lifted off it: 1 to move, 2 or so to stretch. */
  saddleX: number;
  lift: number;
  /** 0 as usual, 1 pushed up tall on straighter arms. */
  sitUp: number;
  /** The back: 1 rounded, -1 hollow. */
  arch: number;
  /** Both shoulders pulled up toward the ears, 0 to 1, and drawn back, -1 to 1. */
  shrug: number;
  drawBack: number;
  gripL: Grip;
  gripR: Grip;
  /** Head turned to the right, and nodded down, from looking up the road. */
  headYaw: number;
  headPitch: number;
  /** Head tipped to the rider's right: levels the eyes when the bike leans left. */
  headRoll: number;
}

const onHood = (): Grip => ({ tops: 0, drops: 0, off: 0, flick: 0 });

export function restInput(): PoseInput {
  // Both pedals forward: every joint is near the middle of its range, which
  // is where a skin should be modelled.
  return {
    phaseL: Math.PI / 2, phaseR: Math.PI / 2,
    standing: 0, crouch: 0, shift: 0, effort: 0, bikeRoll: 0, steer: 0,
    breath: 0, headYaw: 0, headPitch: 0, headRoll: 0,
    sway: 0, saddleX: 0, lift: 0, sitUp: 0, arch: 0, shrug: 0, drawBack: 0,
    gripL: onHood(), gripR: onHood(),
  };
}

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, -1);
const RIGHT = new Vector3(1, 0, 0);

const hips = new Vector3();
const standingHips = new Vector3();
const wrists = new Vector3();
const shoulders = new Vector3();
const trunkUp = new Vector3();
const trunkFront = new Vector3();
const toward = new Vector3();
const along = new Vector3();
const front = new Vector3();
const across = new Vector3();
const lumbar = new Vector3();
const thorax = new Vector3();
const elbow = new Vector3();
const shoulder = new Vector3();
const knee = new Vector3();
const hip = new Vector3();
const ankle = new Vector3();
const axle = new Vector3();
const outward = new Vector3();
const chestFront = new Vector3();
const held = new Vector3();
const turn = new Quaternion();
const holding = new Quaternion();
/** Where each hand holds the bar, or would if it weren't off it. */
const wrist = { L: new Vector3(), R: new Vector3() };
const handTurn = { L: new Quaternion(), R: new Quaternion() };

/** The middle of what a closed hand holds, along the hand and off its back. */
const GRASP = { along: 0.09, back: -0.031 };
/** How far the hand goes round the bar on its way from one hold to another. */
const DETOUR = 0.05;

/** The part of the pedal stroke that reaches a part of the body `lag` radians later. */
const strokeAt = (input: PoseInput, lag: number): number =>
  (Math.sin(input.phaseR - lag) - Math.sin(input.phaseL - lag)) / 2;

const SIDES = ['L', 'R'] as const;

/**
 * Places every bone for one moment of riding. The feet, hands and (seated)
 * hips are given by the bike; everything between is solved from them.
 */
export function solvePose(
  body: BodyMeasurements,
  fit: BikeFit,
  input: PoseInput,
  out: Pose,
): void {
  const s = body.heightM / 1.8;
  const { standing, effort } = input;
  // Positive while the right leg pushes, negative while the left does. It starts
  // at the hips and runs up the body, so that no two parts move as one.
  const push = strokeAt(input, rad(12));
  const pushInBack = strokeAt(input, rad(35));
  const pushInShoulders = strokeAt(input, rad(55));
  // Twice a turn, highest between two strokes.
  const beat = Math.cos(2 * input.phaseR - rad(40));

  // --- Hands: where they hold the bar, which turns, and tips with the bike ---
  for (const side of SIDES) holdBar(fit, input, side, s, wrist[side], handTurn[side]);
  wrists.addVectors(wrist.L, wrist.R).multiplyScalar(0.5);
  const tops = (input.gripL.tops + input.gripR.tops) / 2;
  const drops = (input.gripL.drops + input.gripR.drops) / 2;

  // --- Hips: on the saddle, or carried over the cranks ---
  hips.copy(fit.hips);
  hips.x += (input.saddleX + 0.004 * push * effort) * s;
  hips.y += (0.022 * input.lift + 0.0015 * beat * effort) * s;
  hips.z -= input.shift * 0.022 * s;
  rollWithBike(hips, input.bikeRoll);
  if (standing > 0) {
    // Twice a turn the body rises over the straightening leg.
    standingHips.set(
      0.022 * push * s,
      fit.crank.y + (body.thigh + body.shin) * 0.895 + 0.012 * Math.cos(2 * input.phaseR + rad(20)) * s,
      fit.crank.z - 0.005,
    );
    hips.lerp(standingHips, standing);
  }

  // --- Trunk: the shoulders are where the arms hold them ---
  // Soft elbows give a little with every stroke, and breathing lifts the chest.
  const elbowFlex =
    rad(27) + rad(26) * input.crouch * (1 - 0.6 * drops) * (1 - 0.7 * standing) +
    rad(20) * standing + rad(9) * effort + rad(8) * tops + rad(9) * drops -
    rad(16) * input.sitUp - rad(3.2) * beat * effort - rad(2.6) * input.breath;
  // Out of the saddle the bike swings under the body instead of taking it along.
  const carried = 0.28 - 0.16 * standing;
  const swing = (0.019 * effort + 0.006 * standing) * pushInShoulders * s;
  const swung = (hips.x - input.saddleX * s + wrists.x) * carried + swing;
  const shouldersX = swung + (input.sway + input.saddleX * carried) * s;
  // The arm on the far side of a tipped bike has the longest way to go.
  const farR = Math.abs(wrist.R.x - shouldersX - body.shoulderHalf);
  const farL = Math.abs(wrist.L.x - shouldersX + body.shoulderHalf);
  const sideways = smoothMax(farR, farL, 0.03);
  const armReach = Math.sqrt(
    limbReach(body.upperArm, body.forearm, elbowFlex) ** 2 - sideways * sideways,
  );
  toward.copy(hips);
  toward.x = wrists.x;
  bend(toward, wrists, body.trunk, armReach, UP, shoulders);
  shoulders.x = shouldersX;
  trunkUp.subVectors(shoulders, hips).normalize();
  trunkFront.crossVectors(trunkUp, RIGHT).normalize();

  // The pelvis rocks down on the pushing side and takes the small of the back along.
  const roll = push * (rad(0.6) + rad(2.4) * effort + rad(2) * standing);
  // The back is a bow, not a stick: its joints lie behind the hip-shoulder line.
  const bow = 1 + 0.45 * input.arch;
  lumbar.copy(trunkUp).multiplyScalar(0.21 * body.trunk);
  lumbar.addScaledVector(trunkFront, -0.03 * s * bow);
  if (roll !== 0) lumbar.applyQuaternion(turn.setFromAxisAngle(FORWARD, roll));
  lumbar.add(hips);
  thorax.copy(hips).addScaledVector(trunkUp, 0.47 * body.trunk);
  thorax.addScaledVector(trunkFront, (-0.046 * bow - 0.004 * input.breath) * s);
  thorax.x += 0.004 * pushInBack * effort * s;

  put(out.pelvis, hips, along.subVectors(lumbar, hips), trunkFront);
  tilt(out.pelvis, UP, roll * 0.9);
  put(out.abdomen, lumbar, along.subVectors(thorax, lumbar), trunkFront);
  // The shoulders turn against the hips, about the spine: one up and back, the other
  // down and forward. They follow a turned head a little.
  const twist =
    -pushInShoulders * (rad(0.7) + rad(3.6) * effort + rad(1.5) * standing) - input.headYaw * 0.17;
  put(out.chest, thorax, along.subVectors(shoulders, thorax), trunkFront);
  turn.setFromAxisAngle(trunkUp, twist);
  out.chest.quaternion.premultiply(turn);
  outward.copy(RIGHT).applyQuaternion(turn);
  chestFront.crossVectors(outward, trunkUp).negate();

  // --- Neck and head: the eyes stay on the road whatever the trunk does ---
  gaze(input.headYaw * 0.55, input.headPitch, front);
  along.copy(trunkUp).addScaledVector(UP, 0.4 + 0.25 * input.sitUp).normalize();
  // The neck takes up most of what the shoulders do, and stays upright on a leaning trunk.
  along.x = (-0.75 * swung) / body.neck;
  along.y -= (0.007 * beat * effort * s) / body.neck;
  along.normalize();
  across.copy(shoulders).addScaledVector(trunkUp, 0.02 * s).addScaledVector(trunkFront, -0.03 * s);
  put(out.neck, across, along, front);
  across.addScaledVector(along, body.neck);
  gaze(input.headYaw, input.headPitch, front);
  along.copy(UP).addScaledVector(front, -UP.dot(front)); // exactly across the gaze
  put(out.head, across, along, front);
  tilt(out.head, FORWARD, input.headRoll);

  // --- Arms ---
  const longestArm = limbReach(body.upperArm, body.forearm, rad(12));
  const shrug = (0.024 * input.shrug + 0.003 * input.breath) * s;
  for (const side of SIDES) {
    const sign = side === 'R' ? 1 : -1;
    const grip = side === 'R' ? input.gripR : input.gripL;
    const { upperArm, forearm, hand } = limbBones(out, side);
    shoulder.copy(shoulders).addScaledVector(outward, sign * body.shoulderHalf);
    shoulder.addScaledVector(trunkUp, shrug).addScaledVector(chestFront, -0.02 * input.drawBack * s);
    // Both elbows drift to the side that the trunk does.
    toward.set(
      sign * (0.55 + 0.35 * input.crouch + 0.3 * grip.tops) + 0.16 * effort * pushInBack, -1, 0.35,
    );
    held.copy(wrist[side]);
    holding.copy(handTurn[side]);
    if (grip.off > 0) letGo(shoulder, grip, sign, s, held, holding, toward);
    // Before an elbow would lock, the shoulder comes along.
    along.subVectors(held, shoulder);
    const distance = along.length();
    shoulder.addScaledVector(along, beyond(distance - longestArm, 0.006) / distance);
    bend(shoulder, held, body.upperArm, body.forearm, toward, elbow);
    // Straight out from the line of the arm: never along either bone, however it bends.
    along.subVectors(held, shoulder);
    toward.addScaledVector(along, -toward.dot(along) / along.lengthSq());
    put(upperArm, shoulder, along.subVectors(elbow, shoulder), toward);
    put(forearm, elbow, along.subVectors(held, elbow), toward);
    hand.position.copy(held);
    hand.quaternion.copy(holding);
  }

  // --- Legs ---
  const tracking = clamp(effort * 4, 0, 1);
  for (const side of SIDES) {
    const sign = side === 'R' ? 1 : -1;
    const phase = side === 'R' ? input.phaseR : input.phaseL;
    const { thigh, shin, foot } = limbBones(out, side);
    hip.set(sign * body.hipHalf, 0, 0);
    turn.setFromAxisAngle(FORWARD, roll);
    hip.applyQuaternion(turn);
    turn.setFromAxisAngle(UP, roll * 0.9);
    hip.applyQuaternion(turn).add(hips);

    pedalPosition(fit, side, phase, input.bikeRoll, axle);
    let pitch = footPitch(phase) + rad(9) * standing;
    const longest = (body.thigh + body.shin) * 0.992;
    // A leg that is still too short points its toes, just as far as it must.
    let step = rad(6);
    let homing = false;
    for (let i = 0; i < 20; i++) {
      along.set(0.06 * sign, -Math.sin(pitch), -Math.cos(pitch));
      front.set(0, Math.cos(pitch), -Math.sin(pitch));
      aim(along, front, foot.quaternion);
      tilt(foot, FORWARD, -input.bikeRoll);
      ankle.set(0, -body.ankleBack, body.ankleUp + PEDAL_STACK).applyQuaternion(foot.quaternion);
      ankle.add(axle);
      const reaches = ankle.distanceTo(hip) <= longest;
      if (reaches && (i === 0 || step < rad(0.02))) break;
      homing ||= reaches;
      if (homing) step /= 2;
      pitch += reaches ? -step : step;
    }
    foot.position.copy(ankle);
    // Knees open a little at the top of the stroke and close on the way down.
    toward.set((0.05 + (0.015 + 0.04 * effort) * Math.cos(phase - rad(20)) * tracking) * sign, 0.3, -1);
    bend(hip, ankle, body.thigh, body.shin, toward, knee);
    put(thigh, hip, along.subVectors(knee, hip), toward);
    put(shin, knee, along.subVectors(ankle, knee), toward);
  }
}

const looseTurn = new Quaternion();
const looseAlong = new Vector3();
const looseBack = new Vector3();
const place = new Vector3();

/**
 * Wrist and hand of a hand on the bar: on the hood, or on the way to the flat
 * of the bar or the drops, or there.
 */
function holdBar(
  fit: BikeFit, input: PoseInput, side: 'L' | 'R', s: number, at: Vector3, hand: Quaternion,
): void {
  const sign = side === 'R' ? 1 : -1;
  const { tops, drops } = side === 'R' ? input.gripR : input.gripL;
  const { hood, bar } = fit;
  at.set(sign * (hood.x + 0.012), hood.y + 0.026, hood.z + 0.062);
  aim(looseAlong.set(-0.12 * sign, -0.2, -1), looseBack.set(0.62 * sign, 0.78, 0), hand);
  if (tops > 0) {
    // Palm down, thumb beside the stem, fingers over the front.
    looseAlong.set(-0.2 * sign, -0.28, -1).normalize();
    looseBack.set(0.12 * sign, 1, 0);
    grasp(place.set(sign * 0.112, bar.y, bar.z), looseAlong, looseBack, s, place, looseTurn);
    at.lerp(place, tops);
    hand.slerp(looseTurn, tops);
    at.y += 4 * tops * (1 - tops) * DETOUR * s;
  }
  if (drops > 0) {
    // As one holds a hammer, the back of the hand outward.
    looseAlong.set(-0.05 * sign, -0.72, -0.7).normalize();
    looseBack.set(sign, 0.12, -0.1);
    place.set(sign * (hood.x + 0.0095), bar.y - 0.099, bar.z - 0.048);
    grasp(place, looseAlong, looseBack, s, place, looseTurn);
    at.lerp(place, drops);
    hand.slerp(looseTurn, drops);
    at.x += sign * 4 * drops * (1 - drops) * DETOUR * s;
  }
  turn.setFromAxisAngle(fit.steerAxis, -input.steer);
  at.sub(fit.headTop).applyQuaternion(turn).add(fit.headTop);
  hand.premultiply(turn);
  rollWithBike(at, input.bikeRoll);
  if (input.bikeRoll !== 0) hand.premultiply(turn.setFromAxisAngle(FORWARD, -input.bikeRoll));
}

/** The wrist of a hand closed round `middle`. */
function grasp(
  middle: Vector3, handAlong: Vector3, back: Vector3, s: number, at: Vector3, hand: Quaternion,
): void {
  aim(handAlong, back, hand);
  held.set(0, -GRASP.along * s, -GRASP.back * s).applyQuaternion(hand);
  at.copy(middle).add(held);
}

/** Takes a hand from the bar to beside the body, clear of the thigh. */
function letGo(
  from: Vector3, { off, flick }: Grip, sign: number, s: number,
  at: Vector3, hand: Quaternion, elbowToward: Vector3,
): void {
  place.copy(from);
  place.x += sign * 0.13 * s;
  place.y -= 0.5 * s;
  place.z += 0.02 * s;
  at.lerp(place, off);
  at.x += sign * 4 * off * (1 - off) * 1.4 * DETOUR * s;
  aim(looseAlong.set(-0.08 * sign, -1, -0.12), looseBack.set(sign, 0, -0.25), looseTurn);
  looseTurn.multiply(turn.setFromAxisAngle(RIGHT, flick * off));
  hand.slerp(looseTurn, off);
  elbowToward.lerp(looseBack.set(0.45 * sign, -0.3, 1), off);
}

/** The direction of the eyes. */
function gaze(yaw: number, pitch: number, out: Vector3): Vector3 {
  return out.set(Math.sin(yaw), -0.14 - Math.tan(pitch), -Math.cos(yaw)).normalize();
}

/** The larger of two, without a corner where they are equal. Exact there. */
function smoothMax(a: number, b: number, round: number): number {
  const half = (a - b) / 2;
  return (a + b) / 2 + Math.sqrt(half * half + round * round) - round;
}

/** 0 below 0 and `x` above it, rounded over `edge` to both sides. */
function beyond(x: number, edge: number): number {
  if (x <= -edge) return 0;
  return x >= edge ? x : (x + edge) ** 2 / (4 * edge);
}

/** Where a pedal's axle is, in the same space as the pose. */
export function pedalPosition(
  fit: BikeFit,
  side: 'L' | 'R',
  phase: number,
  bikeRoll: number,
  out: Vector3,
): Vector3 {
  out.set(
    side === 'R' ? PEDAL_OUT : -PEDAL_OUT,
    fit.crank.y + Math.cos(phase) * fit.crankLength,
    fit.crank.z - Math.sin(phase) * fit.crankLength,
  );
  return rollWithBike(out, bikeRoll);
}

/** The pedal axle a posed foot is standing on. */
export function ballOfFoot(body: BodyMeasurements, foot: BonePose, out: Vector3): Vector3 {
  out.set(0, body.ankleBack, -(body.ankleUp + PEDAL_STACK));
  return out.applyQuaternion(foot.quaternion).add(foot.position);
}

/** Tips a point with the bike, about the line between the tyres. */
export function rollWithBike(point: Vector3, roll: number): Vector3 {
  const c = Math.cos(roll);
  const n = Math.sin(roll);
  return point.set(point.x * c - point.y * n, point.x * n + point.y * c, point.z);
}

function limbBones(pose: Pose, side: 'L' | 'R') {
  return side === 'R'
    ? {
        upperArm: pose.upperArmR, forearm: pose.forearmR, hand: pose.handR,
        thigh: pose.thighR, shin: pose.shinR, foot: pose.footR,
      }
    : {
        upperArm: pose.upperArmL, forearm: pose.forearmL, hand: pose.handL,
        thigh: pose.thighL, shin: pose.shinL, foot: pose.footL,
      };
}

function put(bone: BonePose, position: Vector3, direction: Vector3, facing: Vector3): void {
  bone.position.copy(position);
  aim(direction, facing, bone.quaternion);
}

/** Turns a bone about an axis of the bike through the bone's own joint. */
function tilt(bone: BonePose, about: Vector3, angle: number): void {
  if (angle !== 0) bone.quaternion.premultiply(turn.setFromAxisAngle(about, angle));
}
