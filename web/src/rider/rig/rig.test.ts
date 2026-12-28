import { Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { RiderFrame } from '../types';
import { fitBike, rad, WHEEL_RADIUS } from './bikeFit';
import { measureBody } from './body';
import { flexion } from './ik';
import { RiderMotion } from './motion';
import { ballOfFoot, createPose, pedalPosition, restInput, solvePose, type PoseInput } from './pose';
import { Follower } from './smooth';

const SIDES = ['L', 'R'] as const;
const SIZES = [
  { heightM: 1.5, build: 0.85 },
  { heightM: 1.65, build: 1.2 },
  { heightM: 1.8, build: 1 },
  { heightM: 2.0, build: 1.1 },
];
const RIDING: Record<string, Partial<PoseInput>> = {
  seated: {},
  climbing: { shift: 1, effort: 1, bikeRoll: 0.01 },
  descending: { shift: -1, crouch: 1 },
  standing: { standing: 1, effort: 1, bikeRoll: rad(6) },
  rising: { standing: 0.5, effort: 1, bikeRoll: rad(-3) },
  steering: { steer: rad(12), headYaw: 0.4 },
};

for (const size of SIZES) {
  const body = measureBody(size);
  const fit = fitBike(body);
  const pose = createPose();

  describe(`${size.heightM} m rider`, () => {
    for (const [name, state] of Object.entries(RIDING)) {
      it(`keeps feet on the pedals and hands on the hoods: ${name}`, () => {
        const axle = new Vector3();
        const ball = new Vector3();
        const tip = new Vector3();
        for (let degree = 0; degree < 360; degree += 3) {
          const phaseR = rad(degree);
          const input = { ...restInput(), ...state, phaseR, phaseL: phaseR + Math.PI };
          solvePose(body, fit, input, pose);
          for (const side of SIDES) {
            const thigh = pose[`thigh${side}`];
            const shin = pose[`shin${side}`];
            const foot = pose[`foot${side}`];
            pedalPosition(fit, side, side === 'R' ? phaseR : phaseR + Math.PI, input.bikeRoll, axle);
            ballOfFoot(body, foot, ball);
            expect(ball.distanceTo(axle)).toBeLessThan(1e-6);

            // Bones keep their length, end to end: no gaps, no stretching.
            const end = (bone: typeof thigh, length: number) =>
              tip.set(0, length, 0).applyQuaternion(bone.quaternion).add(bone.position);
            expect(end(thigh, body.thigh).distanceTo(shin.position)).toBeLessThan(1e-6);
            expect(end(shin, body.shin).distanceTo(foot.position)).toBeLessThan(1e-6);
            const upperArm = pose[`upperArm${side}`];
            const forearm = pose[`forearm${side}`];
            const hand = pose[`hand${side}`];
            expect(end(upperArm, body.upperArm).distanceTo(forearm.position)).toBeLessThan(1e-6);
            expect(end(forearm, body.forearm).distanceTo(hand.position)).toBeLessThan(1e-6);

            // The knee is ahead of the hip-ankle line and never locked or folded.
            const flex = flexion(thigh.position, shin.position, foot.position);
            expect(flex).toBeGreaterThan(rad(10));
            expect(flex).toBeLessThan(rad(135));
            const along = foot.position.clone().sub(thigh.position);
            const t = (shin.position.y - thigh.position.y) / along.y;
            expect(shin.position.z).toBeLessThan(thigh.position.z + along.z * t);
          }
        }
      });
    }

    it('sits like a road cyclist', () => {
      let straightest = Infinity;
      for (let degree = 0; degree < 360; degree += 3) {
        const phaseR = rad(degree);
        solvePose(body, fit, { ...restInput(), phaseR, phaseL: phaseR + Math.PI }, pose);
        const { thighR, shinR, footR, upperArmR, forearmR, handR } = pose;
        straightest = Math.min(
          straightest,
          flexion(thighR.position, shinR.position, footR.position),
        );
        const elbow = flexion(upperArmR.position, forearmR.position, handR.position);
        expect(elbow).toBeGreaterThan(rad(10));
        expect(elbow).toBeLessThan(rad(50));
      }
      // Saddle height by the usual rule: 25 to 40 degrees at the bottom.
      expect(straightest).toBeGreaterThan(rad(25));
      expect(straightest).toBeLessThan(rad(40));
      const trunk = pose.neck.position.clone().sub(pose.pelvis.position);
      const angle = Math.atan2(trunk.y, -trunk.z);
      expect(angle).toBeGreaterThan(rad(30));
      expect(angle).toBeLessThan(rad(58));
    });
  });
}

function frame(over: Partial<RiderFrame>): RiderFrame {
  const { dt = 1 / 60, speedMps = 9 } = over;
  return {
    dt, position: new Vector3(), heading: 0, gradient: 0, curvature: 0,
    travelled: speedMps * dt, speedMps, cadenceRpm: 90, powerW: 200, ...over,
  };
}

describe('motion', () => {
  it('rolls the wheels exactly as far as the ground, at any frame rate', () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 9, 0.7]) {
      const motion = new RiderMotion();
      let distance = 0;
      let turned = 0;
      let before = motion.wheelTurn;
      for (let t = 0; t < 20; t += dt) {
        const speedMps = 6 + 4 * Math.sin(t);
        const full = Math.floor((speedMps * dt) / WHEEL_RADIUS / (2 * Math.PI));
        motion.update(frame({ dt, speedMps }));
        distance += speedMps * dt;
        const step = motion.wheelTurn - before;
        turned += (step < 0 ? step + 2 * Math.PI : step) + full * 2 * Math.PI;
        before = motion.wheelTurn;
      }
      expect(turned * WHEEL_RADIUS).toBeCloseTo(distance, 6);
    }
  });

  it('turns the cranks at the cadence and stops them when coasting', () => {
    const motion = new RiderMotion();
    for (let i = 0; i < 60; i++) motion.update(frame({}));
    let turns = 0;
    let before = motion.crankTurn;
    for (let i = 0; i < 60 * 60; i++) {
      motion.update(frame({}));
      if (motion.crankTurn < before) turns++;
      before = motion.crankTurn;
    }
    expect(Math.abs(turns - 90)).toBeLessThanOrEqual(1);
    for (let i = 0; i < 120; i++) motion.update(frame({ cadenceRpm: 0, powerW: 0 }));
    const stopped = motion.crankTurn;
    const wheel = motion.wheelTurn;
    motion.update(frame({ cadenceRpm: 0, powerW: 0 }));
    expect(motion.crankTurn).toBe(stopped);
    expect(motion.wheelTurn).not.toBe(wheel);
  });

  it('stands up to grind, sits to spin, and never flickers on noise', () => {
    const motion = new RiderMotion();
    const grind = { powerW: 340, cadenceRpm: 65, gradient: 0.09, speedMps: 4 };
    let steepest = 0;
    let last = 0;
    let highest = 0;
    for (let i = 0; i < 60 * 15; i++) {
      const noise = i % 3 === 0 ? 1 : -1; // 20 Hz, alternating
      motion.update(frame({ ...grind, powerW: 340 + 90 * noise, cadenceRpm: 65 + 4 * noise }));
      steepest = Math.max(steepest, Math.abs(motion.pose.standing - last));
      last = motion.pose.standing;
      highest = Math.max(highest, last);
    }
    expect(highest).toBeGreaterThan(0.98);
    expect(steepest).toBeLessThan(0.03); // per frame: no jump
    for (let i = 0; i < 60 * 10; i++) motion.update(frame({}));
    expect(motion.pose.standing).toBeLessThan(0.02);
    for (let i = 0; i < 60 * 60; i++) motion.update(frame({ powerW: 200 + 60 * Math.sin(i) }));
    expect(motion.pose.standing).toBeLessThan(0.001);
  });

  it('moves every joint smoothly through noisy telemetry and hard changes', () => {
    const body = measureBody(SIZES[2]!);
    const fit = fitBike(body);
    const pose = createPose();
    const motion = new RiderMotion();
    const last = new Map<string, Vector3>();
    let fastest = 0;
    let stood = 0;
    let noise = 0;
    for (let i = 0; i < 60 * 120; i++) {
      const t = i / 60;
      if (i % 3 === 0) noise = Math.sin(i * 12.9898) % 1; // held for a 20 Hz tick
      const grinding = t % 60 > 20 && t % 60 < 40;
      const coasting = t % 60 > 50;
      motion.update(frame({
        speedMps: coasting ? 15 : 5,
        cadenceRpm: coasting ? 0 : (grinding ? 62 : 95) + 4 * noise,
        powerW: coasting ? 0 : (grinding ? 380 : 220) + 80 * noise,
        gradient: grinding ? 0.1 : coasting ? -0.08 : 0,
        curvature: Math.sin(t / 3) / 40,
      }));
      stood = Math.max(stood, motion.pose.standing);
      solvePose(body, fit, motion.pose, pose);
      for (const [name, { position }] of Object.entries(pose)) {
        const before = last.get(name);
        if (before && i > 60) fastest = Math.max(fastest, before.distanceTo(position) * 60);
        last.set(name, position.clone());
      }
    }
    expect(stood).toBeGreaterThan(0.95);
    // Feet at 99 rpm circle at 1.8 m/s; nothing may move much faster.
    expect(fastest).toBeLessThan(2.4);
  });

  it('leans right in a right-hand bend, and steers that way', () => {
    const motion = new RiderMotion();
    for (let i = 0; i < 240; i++) motion.update(frame({ curvature: 1 / 40, speedMps: 8 }));
    expect(motion.lean).toBeCloseTo(Math.atan(64 / 40 / 9.81), 3);
    expect(motion.pose.steer).toBeGreaterThan(0.01);
    expect(motion.pose.headYaw).toBeGreaterThan(0);
  });
});

describe('Follower', () => {
  it('reaches a target without overshoot, the same way at any frame rate', () => {
    const at = (fps: number) => {
      const follower = new Follower(0, 0.5);
      for (let i = 0; i < fps; i++) expect(follower.update(1, 1 / fps)).toBeLessThanOrEqual(1);
      return follower.value;
    };
    expect(at(144)).toBeCloseTo(at(20), 6);
    expect(at(60)).toBeGreaterThan(0.9);
  });
});
