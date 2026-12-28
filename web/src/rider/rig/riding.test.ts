import { Quaternion, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { RiderFrame } from '../types';
import { fitBike, rad } from './bikeFit';
import { measureBody } from './body';
import type { Habit } from './habits';
import { flexion } from './ik';
import { RiderMotion } from './motion';
import { BONES, createPose, restInput, solvePose, type BoneName, type Pose, type PoseInput } from './pose';

/** How the whole body moves while riding: how much, how evenly, and without a jerk. */

const body = measureBody({ heightM: 1.8, build: 1 });
const fit = fitBike(body);
const FPS = 60;

function frame(over: Partial<RiderFrame> = {}): RiderFrame {
  const { dt = 1 / FPS, speedMps = 8 } = over;
  return {
    dt, position: new Vector3(), heading: 0, gradient: 0, curvature: 0,
    travelled: speedMps * dt, speedMps, cadenceRpm: 85, powerW: 120, ...over,
  };
}
const EASY = { powerW: 60, cadenceRpm: 70 };
const STEADY = { powerW: 120, cadenceRpm: 85 };
const HARD = { powerW: 250, cadenceRpm: 90 };

/** How far each part goes in one turn of the cranks, in millimetres: across, up and along. */
function travel(over: Partial<RiderFrame>): Record<BoneName, Vector3> & { roll: number } {
  const motion = new RiderMotion();
  const pose = createPose();
  for (let i = 0; i < 25 * FPS; i++) motion.update(frame(over));
  const lo = new Map<BoneName, Vector3>();
  const hi = new Map<BoneName, Vector3>();
  let roll = 0;
  const steps = 60;
  const dt = 60 / over.cadenceRpm! / steps;
  for (let i = 0; i < steps; i++) {
    motion.update(frame({ ...over, dt }));
    solvePose(body, fit, motion.pose, pose);
    roll = Math.max(roll, Math.abs(motion.pose.bikeRoll));
    for (const name of BONES) {
      const at = pose[name].position;
      lo.set(name, (lo.get(name) ?? at.clone()).min(at));
      hi.set(name, (hi.get(name) ?? at.clone()).max(at));
    }
  }
  const spans = BONES.map((name) => [name, hi.get(name)!.sub(lo.get(name)!).multiplyScalar(1000)]);
  return { ...Object.fromEntries(spans), roll };
}

describe('the pedal stroke', () => {
  const easy = travel(EASY);
  const steady = travel(STEADY);
  const hard = travel(HARD);

  it('moves the shoulders and elbows visibly, even at 60 W, and never wildly', () => {
    for (const side of ['L', 'R'] as const) {
      const shoulder = `upperArm${side}` as const;
      const elbow = `forearm${side}` as const;
      expect(easy[shoulder].length()).toBeGreaterThan(12);
      expect(easy[elbow].length()).toBeGreaterThan(15);
      expect(steady[shoulder].length()).toBeGreaterThan(18);
      expect(steady[elbow].length()).toBeGreaterThan(24);
      expect(hard[shoulder].length()).toBeGreaterThan(24);
      expect(hard[shoulder].length()).toBeLessThan(48);
      expect(hard[elbow].length()).toBeLessThan(60);
    }
  });

  it('is quieter the easier it is', () => {
    for (const name of ['upperArmL', 'upperArmR', 'chest', 'pelvis'] as const) {
      expect(easy[name].length()).toBeLessThan(steady[name].length());
      expect(steady[name].length()).toBeLessThan(hard[name].length());
    }
  });

  it('leaves the head far steadier than the shoulders', () => {
    for (const ridden of [easy, steady, hard]) {
      expect(ridden.head.length()).toBeLessThan(0.55 * ridden.upperArmR.length());
      expect(ridden.head.length()).toBeLessThan(18);
    }
  });

  it('rocks the seated bike a little', () => {
    expect(easy.roll).toBeGreaterThan(rad(0.25));
    expect(hard.roll).toBeLessThan(rad(1));
  });

  it('bends the spine: hips one way, shoulders the other', () => {
    const pose = createPose();
    const phaseR = rad(100); // the right leg pushing
    solvePose(body, fit, { ...restInput(), phaseR, phaseL: phaseR + Math.PI, effort: 0.7 }, pose);
    expect(pose.thighR.position.y).toBeLessThan(pose.thighL.position.y - 0.003);
    expect(pose.upperArmR.position.y).toBeGreaterThan(pose.upperArmL.position.y + 0.003);
  });

  it('is relative to what the rider can do', () => {
    const strong = travel({ ...HARD, powerW: 300, ftpW: 400 });
    const weak = travel({ ...HARD, powerW: 300, ftpW: 150 });
    expect(strong.upperArmR.length()).toBeLessThan(0.93 * weak.upperArmR.length());
    // Without a usable number it is an ordinary rider's.
    const usual = travel({ ...HARD, powerW: 300 });
    for (const ftpW of [0, -5, NaN]) {
      expect(travel({ ...HARD, powerW: 300, ftpW }).upperArmR.length()).toBeCloseTo(usual.upperArmR.length(), 6);
    }
    // Twice as hard as hard doesn't look twice as hard.
    expect(travel({ ...HARD, powerW: 700 }).upperArmR.length()).toBeLessThan(1.4 * hard.upperArmR.length());
  });

  it('is the same on both sides', () => {
    const pose = createPose();
    const other = createPose();
    for (let degree = 0; degree < 360; degree += 15) {
      const phaseR = rad(degree);
      const doing = { effort: 0.8, standing: 0.4, breath: 0.5, shrug: 0.3 };
      const right = { ...restInput(), ...doing, phaseR, phaseL: phaseR + Math.PI, bikeRoll: 0.03 };
      const left = { ...right, phaseR: phaseR + Math.PI, phaseL: phaseR, bikeRoll: -0.03 };
      solvePose(body, fit, right, pose);
      solvePose(body, fit, left, other);
      for (const name of BONES) {
        const twin = name.replace(/[LR]$/, (side) => (side === 'L' ? 'R' : 'L')) as BoneName;
        const [a, b] = [pose[name].position, other[twin].position];
        expect(Math.hypot(a.x + b.x, a.y - b.y, a.z - b.z)).toBeLessThan(1e-6);
      }
    }
  });
});

/** Watches a rider frame by frame for anything that jumps or comes apart. */
class Watcher {
  fastest = 0;
  /** The largest change of speed from one frame to the next, m/s: a jerk shows here first. */
  roughest = 0;
  turned = 0;
  private readonly pose = createPose();
  private readonly at = new Map<BoneName, Vector3>();
  private readonly step = new Map<BoneName, Vector3>();
  private readonly facing = new Map<BoneName, Quaternion>();

  look(input: PoseInput): Pose {
    solvePose(body, fit, input, this.pose);
    for (const name of BONES) {
      const { position, quaternion } = this.pose[name];
      const before = this.at.get(name);
      if (before) {
        const step = position.clone().sub(before).multiplyScalar(FPS);
        this.fastest = Math.max(this.fastest, step.length());
        const last = this.step.get(name);
        if (last && !/shin|foot|thigh/.test(name)) {
          this.roughest = Math.max(this.roughest, last.distanceTo(step));
        }
        this.step.set(name, step);
        this.turned = Math.max(this.turned, this.facing.get(name)!.angleTo(quaternion));
      }
      this.at.set(name, position.clone());
      this.facing.set(name, quaternion.clone());
      expect(position.toArray().every(Number.isFinite)).toBe(true);
    }
    for (const side of ['L', 'R'] as const) {
      // Every bone still ends where the next begins.
      const { pose } = this;
      const hand = pose[`hand${side}`].position;
      const elbow = pose[`forearm${side}`].position;
      expect(elbow.distanceTo(hand)).toBeCloseTo(body.forearm, 5);
      const foot = pose[`foot${side}`].position;
      expect(pose[`shin${side}`].position.distanceTo(foot)).toBeCloseTo(body.shin, 4);
      expect(flexion(pose[`upperArm${side}`].position, elbow, hand)).toBeGreaterThan(rad(4));
    }
    return this.pose;
  }
}

describe('without a jerk', () => {
  const run = (seconds: number, at: (t: number) => Partial<RiderFrame>, seed = 0) => {
    const motion = new RiderMotion(seed);
    const watcher = new Watcher();
    for (let i = 0; i < seconds * FPS; i++) {
      motion.update(frame(at(i / FPS)));
      watcher.look(motion.pose);
    }
    return watcher;
  };

  it('at every cadence from 0 to 130 and back', () => {
    const watcher = run(80, (t) => {
      const cadenceRpm = 130 * (1 - Math.abs(t / 40 - 1));
      return { cadenceRpm, powerW: cadenceRpm * 2 };
    });
    // Feet at 130 rpm circle at 2.4 m/s.
    expect(watcher.fastest).toBeLessThan(2.9);
    expect(watcher.roughest).toBeLessThan(0.3);
    expect(watcher.turned).toBeLessThan(0.2);
  });

  it('when pedalling stops and starts, and the ride is paused', () => {
    const watcher = run(90, (t) => {
      const phase = t % 15;
      if (phase > 12) return { speedMps: 0, cadenceRpm: 0, powerW: 0 };
      if (phase > 8) return { cadenceRpm: 0, powerW: 0 };
      return { powerW: 180, cadenceRpm: 88 };
    });
    expect(watcher.fastest).toBeLessThan(2.4);
    expect(watcher.roughest).toBeLessThan(0.3);
  });

  it('in a route test, where speed and place jump', () => {
    const watcher = run(60, (t) => {
      const going = Math.floor(t / 4) % 2 === 0;
      const gradient = 0.12 * Math.sign(Math.sin(t * 0.9));
      return going
        ? { speedMps: 22, cadenceRpm: 110, powerW: 180, gradient, curvature: 0.02 * Math.sign(Math.sin(t)) }
        : { speedMps: 0, cadenceRpm: 0, powerW: 0, gradient };
    });
    expect(watcher.fastest).toBeLessThan(2.9);
    expect(watcher.roughest).toBeLessThan(0.4);
  });

  const HABITS: Habit[] = [
    'resettle', 'shoulders', 'shakeLeft', 'shakeRight', 'lookBack', 'stretch',
    'toTops', 'toHoods', 'toDrops', 'toHoods',
  ];
  it('through every habit, also when the rider gets up in the middle of it', () => {
    for (const interrupted of [false, true]) {
      const motion = new RiderMotion();
      const watcher = new Watcher();
      const ride = (seconds: number, over: Partial<RiderFrame>) => {
        for (let i = 0; i < seconds * FPS; i++) {
          motion.update(frame(over));
          const pose = watcher.look(motion.pose);
          for (const side of ['L', 'R'] as const) {
            // Hands and forearms stay clear of the thighs.
            const hand = pose[`hand${side}`].position;
            const knee = pose[`shin${side}`].position;
            const hip = pose[`thigh${side}`].position;
            expect(distanceToSegment(hand, hip, knee)).toBeGreaterThan(0.095);
          }
        }
      };
      ride(5, STEADY);
      for (const habit of HABITS) {
        motion.habits.perform(habit);
        if (interrupted) {
          ride(1.3, STEADY);
          ride(9, { powerW: 330, cadenceRpm: 60, gradient: 0.08, speedMps: 4 });
          ride(3, STEADY);
        } else {
          ride(habit === 'stretch' ? 8 : 7, habit === 'stretch' ? { powerW: 0, cadenceRpm: 0 } : STEADY);
        }
      }
      expect(watcher.fastest).toBeLessThan(2.4);
      expect(watcher.roughest).toBeLessThan(0.3);
      expect(watcher.turned).toBeLessThan(0.2);
    }
  });
});

const near = new Vector3();
function distanceToSegment(p: Vector3, a: Vector3, b: Vector3): number {
  const along = b.clone().sub(a);
  const t = Math.min(Math.max(near.subVectors(p, a).dot(along) / along.lengthSq(), 0), 1);
  return near.copy(a).addScaledVector(along, t).distanceTo(p);
}

describe('now and then', () => {
  /** What a rider does in an hour of easy riding, and when. */
  const hour = (seed: number, over: Partial<RiderFrame> = STEADY) => {
    const motion = new RiderMotion(seed);
    const done: { habit: Habit; at: number }[] = [];
    let last: Habit | null = null;
    const input = frame({ ...over, dt: 1 / 20 });
    for (let i = 0; i < 3600 * 20; i++) {
      motion.update(input);
      const { doing } = motion.habits;
      if (doing && doing !== last) done.push({ habit: doing, at: i / 20 });
      last = doing;
    }
    return done;
  };

  it('does a bit of everything, seldom and one at a time', () => {
    const done = hour(0);
    expect(done.length).toBeGreaterThan(45);
    expect(done.length).toBeLessThan(160);
    const kinds = new Set(done.map(({ habit }) => habit));
    for (const habit of ['resettle', 'shoulders', 'lookBack', 'toTops', 'toDrops', 'toHoods'] as const) {
      expect(kinds).toContain(habit);
    }
    expect(kinds).not.toContain('stretch'); // only when coasting
    // The next begins after the last has ended.
    for (let i = 1; i < done.length; i++) expect(done[i]!.at - done[i - 1]!.at).toBeGreaterThan(1.3);
    // Nothing like a rhythm: the gaps are all over the place.
    const gaps = done.slice(1).map(({ at }, i) => at - done[i]!.at);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(25);
  });

  it('keeps riders with different seeds out of step', () => {
    const [a, b] = [hour(1), hour(2)];
    const together = a.filter(({ at }) => b.some((other) => Math.abs(other.at - at) < 0.5));
    expect(together.length).toBeLessThan(a.length * 0.15);
    const [one, two] = [new RiderMotion(1), new RiderMotion(2)];
    expect(Math.abs(one.crankTurn - two.crankTurn)).toBeGreaterThan(0.3);
  });

  it('keeps them from getting up together for a change on a long climb', () => {
    const firstUp = (seed: number) => {
      const motion = new RiderMotion(seed);
      const climb = frame({ powerW: 130, cadenceRpm: 75, gradient: 0.02, speedMps: 5, dt: 1 / 20 });
      for (let i = 0; i < 600 * 20; i++) {
        motion.update(climb);
        if (motion.pose.standing > 0.5) return i / 20;
      }
      return Infinity;
    };
    const times = [1, 2, 3, 4].map(firstUp).sort((a, b) => a - b);
    expect(times.at(-1)).toBeLessThan(Infinity);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThan(3);
  });

  it('moves as smoothly with a very large seed', () => {
    const motion = new RiderMotion(1.8e12); // the time of day, say
    const steps: number[] = [];
    for (let i = 0; i < 10 * FPS; i++) motion.update(frame({ cadenceRpm: 0, powerW: 0, speedMps: 20 }));
    for (let i = 0; i < 20; i++) {
      const before = motion.pose.sway;
      motion.update(frame({ cadenceRpm: 0, powerW: 0, speedMps: 20 }));
      if (i > 0) steps.push(motion.pose.sway - before);
    }
    const uneven = steps.slice(1).map((step, i) => Math.abs(step - steps[i]!));
    expect(Math.max(...uneven)).toBeLessThan(5e-6);
  });

  it('stretches when coasting, and does nothing of the kind standing still', () => {
    expect(hour(0, { cadenceRpm: 0, powerW: 0 }).some(({ habit }) => habit === 'stretch')).toBe(true);
    expect(hour(0, { speedMps: 0, cadenceRpm: 0, powerW: 0 })).toEqual([]);
  });

  it('is never quite still, not even coasting', () => {
    const motion = new RiderMotion();
    const pose = createPose();
    const coast = { cadenceRpm: 0, powerW: 0 };
    for (let i = 0; i < 5 * FPS; i++) motion.update(frame(coast));
    solvePose(body, fit, motion.pose, pose);
    const before = pose.upperArmR.position.clone();
    let moved = 0;
    for (let i = 0; i < 4 * FPS; i++) {
      motion.update(frame(coast));
      solvePose(body, fit, motion.pose, pose);
      moved = Math.max(moved, pose.upperArmR.position.distanceTo(before));
    }
    expect(moved).toBeGreaterThan(0.002);
  });
});

describe('out of the saddle', () => {
  /** Seconds of each time the rider stood, over `minutes`. */
  const stands = (minutes: number, over: Partial<RiderFrame>, warmUp: Partial<RiderFrame> = STEADY) => {
    const motion = new RiderMotion();
    for (let i = 0; i < 40 * FPS; i++) motion.update(frame(warmUp));
    const times: number[] = [];
    let up = 0;
    for (let i = 0; i < minutes * 60 * FPS; i++) {
      motion.update(frame(over));
      if (motion.pose.standing > 0.5) up += 1 / FPS;
      else if (up > 0) {
        times.push(up);
        up = 0;
      }
    }
    return times;
  };

  it('happens at efforts an ordinary rider reaches', () => {
    expect(stands(2, { powerW: 150, cadenceRpm: 62, gradient: 0.06, speedMps: 4 }).length).toBeGreaterThan(0);
    expect(stands(2, { powerW: 190, cadenceRpm: 72, gradient: 0.04, speedMps: 5 }).length).toBeGreaterThan(0);
  });

  it('lasts neither a moment nor for ever', () => {
    for (const powerW of [150, 250, 400]) {
      for (const time of stands(5, { powerW, cadenceRpm: 62, gradient: 0.07, speedMps: 4 })) {
        expect(time).toBeGreaterThan(5);
        expect(time).toBeLessThan(23);
      }
    }
  });

  it('is for climbs and hard pushes, not for riding along', () => {
    expect(stands(15, STEADY)).toEqual([]);
    expect(stands(15, EASY)).toEqual([]);
    expect(stands(15, { powerW: 210, cadenceRpm: 90 }, HARD)).toEqual([]);
  });

  it('swings the bike under a body that stays over the cranks', () => {
    const pose = createPose();
    let hands = 0;
    let head = 0;
    for (let degree = 0; degree < 360; degree += 5) {
      const phaseR = rad(degree);
      solvePose(body, fit, {
        ...restInput(), phaseR, phaseL: phaseR + Math.PI,
        standing: 1, effort: 0.8, bikeRoll: rad(5) * Math.sin(phaseR),
      }, pose);
      hands = Math.max(hands, Math.abs(pose.handR.position.x + pose.handL.position.x) / 2);
      head = Math.max(head, Math.abs(pose.head.position.x));
    }
    expect(hands).toBeGreaterThan(0.06);
    expect(head).toBeLessThan(0.03);
  });
});

it('leans into an acceleration and sits up when easing off', () => {
  const height = (motion: RiderMotion) => {
    const pose = createPose();
    solvePose(body, fit, motion.pose, pose);
    return pose.neck.position.y;
  };
  const settle = (motion: RiderMotion, seconds: number, over: Partial<RiderFrame>) => {
    let sum = 0;
    for (let i = 0; i < seconds * FPS; i++) {
      motion.update(frame(over));
      if (i >= (seconds - 1) * FPS) sum += height(motion) / FPS;
    }
    return sum;
  };
  const motion = new RiderMotion();
  const cruising = settle(motion, 30, STEADY);
  expect(settle(motion, 3, { powerW: 240, cadenceRpm: 95, speedMps: 9 })).toBeLessThan(cruising - 0.008);
  settle(motion, 30, { powerW: 200, cadenceRpm: 90 });
  expect(settle(motion, 3, { powerW: 40, cadenceRpm: 70 })).toBeGreaterThan(cruising + 0.004);
});
