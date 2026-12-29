import { expect, it } from 'vitest';
import { GhostTrack } from './ghostTrack';

const track = (distance_m: number[], limit?: number) =>
  new GhostTrack(
    { distance_m, cadence_rpm: distance_m.map((_, i) => 80 + i), power_w: distance_m.map(() => 200) },
    limit,
  );

it('goes through every second, smoothly and never back', () => {
  const metres = [0, 1, 4, 9, 9, 9, 12, 20, 29, 38];
  const ghost = track(metres);
  metres.forEach((m, s) => expect(ghost.at(s).distance).toBeCloseTo(m, 9));
  let before = ghost.at(0);
  for (let s = 0.02; s < 9; s += 0.02) {
    const now = ghost.at(s);
    expect(now.distance).toBeGreaterThanOrEqual(before.distance - 1e-9);
    expect(Math.abs(now.speed - before.speed)).toBeLessThan(0.7);
    expect((now.distance - before.distance) / 0.02).toBeCloseTo((now.speed + before.speed) / 2, 0);
    before = now;
  }
  expect(ghost.at(4.4)).toMatchObject({ distance: 9, speed: 0 });
  expect(ghost.at(2.5).cadence).toBeCloseTo(82.5);
});

it('knows when it was somewhere, and where it never was', () => {
  const ghost = track([0, 10, 20, 20, 20, 30]);
  expect(ghost.timeAt(0)).toBe(0);
  expect(ghost.timeAt(15)).toBeCloseTo(1.5);
  expect(ghost.timeAt(20)).toBe(2); // where it stood: when it got there
  expect(ghost.timeAt(25)).toBeCloseTo(4.5);
  expect(ghost.timeAt(30)).toBe(5);
  expect(ghost.timeAt(30.1)).toBeNull();
});

it('rolls out where its ride ended', () => {
  const ghost = track([0, 10, 20, 30]);
  expect([ghost.endS, ghost.endM]).toEqual([3, 30]);
  expect(ghost.at(4).distance).toBeGreaterThan(33);
  expect(ghost.at(4)).toMatchObject({ cadence: 0, power: 0 });
  expect(ghost.at(60).distance).toBeLessThan(51);
});

it('ends at the end of a road', () => {
  const ghost = track([0, 10, 20, 30, 30, 30], 25);
  expect([ghost.endS, ghost.endM]).toEqual([2.5, 25]);
  expect(ghost.at(4)).toMatchObject({ distance: 25, speed: 0 });
});

it('makes nothing of nothing', () => {
  for (const none of [track([]), track([0])]) {
    expect(none.endS).toBe(0);
    expect(none.at(5)).toEqual({ distance: 0, speed: 0, cadence: 0, power: 0 });
    expect(none.timeAt(3)).toBeNull();
  }
});
