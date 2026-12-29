import { describe, expect, it } from 'vitest';
import {
  CHEWING, contactShare, createSkeleton, CROUCHED, GRAZING, hopping, landsAhead, LENGTH, RATE, SOLE, solve, STANDING, UPRIGHT, type Skeleton, type Stance,
} from './pose';

const ballOf = ({ foot }: Skeleton) => ({ z: foot.z + Math.cos(foot.angle) * LENGTH.foot, y: foot.y + Math.sin(foot.angle) * LENGTH.foot });
const noseOf = ({ head }: Skeleton) => head.y + Math.sin(head.angle) * 0.2;
const tipOf = ({ tail4 }: Skeleton) => tail4.y + Math.sin(tail4.angle) * LENGTH.tail;

describe('a kangaroo at rest', () => {
  it.each(Object.entries({ STANDING, UPRIGHT, GRAZING, CHEWING, CROUCHED }))('has its feet and its tail on the ground: %s', (_, stance) => {
    const bones = solve(stance, createSkeleton());
    expect(ballOf(bones).y).toBeCloseTo(SOLE, 2);
    expect(ballOf(bones).z).toBeCloseTo(stance.ballZ, 2);
    expect(tipOf(bones)).toBeGreaterThan(0);
    expect(tipOf(bones)).toBeLessThan(0.06);
  });

  it('has its nose in the grass to feed and is tallest when it looks around', () => {
    const nose = (stance: Stance) => noseOf(solve(stance, createSkeleton()));
    expect(nose(GRAZING)).toBeLessThan(0.2);
    expect(nose(GRAZING)).toBeGreaterThan(0);
    expect(nose(UPRIGHT)).toBeGreaterThan(nose(STANDING));
    expect(nose(STANDING)).toBeGreaterThan(nose(CHEWING));
  });
});

describe.each([2.5, 5, 7.5])('hopping at %s m/s', (speed) => {
  const share = contactShare(speed);
  const at = (phase: number) => {
    const planted = landsAhead(speed) - (speed * Math.min(phase, share)) / RATE;
    return solve(hopping(phase, speed, planted, { ...STANDING }), createSkeleton());
  };

  it('keeps its feet in one place on the ground and off it in the air', () => {
    for (let phase = 0; phase < share; phase += 0.02) {
      expect(ballOf(at(phase)).y).toBeCloseTo(SOLE, 1);
      expect(ballOf(at(phase)).z + (speed * phase) / RATE).toBeCloseTo(landsAhead(speed), 1);
    }
    expect(ballOf(at((1 + share) / 2)).y).toBeGreaterThan(0.08);
  });

  it('has nothing in the ground, and no jerk from one moment to the next', () => {
    let before = at(0);
    for (let phase = 0.01; phase <= 1; phase += 0.01) {
      const now = at(phase % 1);
      for (const { y } of Object.values(now)) expect(y).toBeGreaterThan(0);
      expect(tipOf(now)).toBeGreaterThan(0.1);
      expect(Math.hypot(now.head.z - before.head.z, now.head.y - before.head.y)).toBeLessThan(0.04);
      expect(Math.hypot(ballOf(now).z - ballOf(before).z, ballOf(now).y - ballOf(before).y)).toBeLessThan(0.12);
      before = now;
    }
  });
});
