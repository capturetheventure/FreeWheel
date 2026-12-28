import { expect, it } from 'vitest';
import { formatAbout, secondsFor, speedAfter } from './pace';

const pace = { massKg: 83, powerW: 140 };
const course = (...points: [distance_m: number, elevation_m: number][]) => ({
  total_distance_m: points.at(-1)![0],
  points: points.map(([distance_m, elevation_m]) => ({ distance_m, elevation_m })),
});

/** All figures here are what `physics.advance` gives for the same rider, at its 20 steps a second. */
it('rides as the bridge does', () => {
  const settled = (gradient: number) => {
    let speed = 0;
    for (let i = 0; i < 600; i++) speed = speedAfter(speed, gradient, 1, pace);
    return speed;
  };
  expect(settled(0)).toBeCloseTo(8.2436, 3);
  expect(settled(7)).toBeCloseTo(2.2376, 3);
  const off = (seconds: number | null, by: number) => Math.abs(seconds! / by - 1);
  expect(off(secondsFor(course([0, 0], [10_000, 0]), pace), 1224)).toBeLessThan(0.01);
  expect(off(secondsFor(course([0, 0], [5000, 350]), pace), 2236)).toBeLessThan(0.01);
  const hill = course([0, 0], [3000, 150], [6000, 0], [9000, 30]);
  expect(off(secondsFor(hill, pace), 1637)).toBeLessThan(0.01);
});

it('has no time for somebody who would never get there', () => {
  expect(secondsFor(course([0, 0], [50_000, 10_000]), { massKg: 250, powerW: 10 })).toBeNull();
});

it('is no more exact than it can be', () => {
  expect(formatAbout(20)).toBe('1 min');
  expect(formatAbout(14.4 * 60)).toBe('14 min');
  expect(formatAbout(38 * 60)).toBe('40 min');
  expect(formatAbout(58.5 * 60)).toBe('1 h');
  expect(formatAbout(84 * 60)).toBe('1 h 25 min');
});
