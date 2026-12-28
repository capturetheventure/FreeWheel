import { expect, it } from 'vitest';
import { coveredBelow, Outlook } from './outlook';

it('counts only what stands in front of the rider, in the middle of the window', () => {
  const box = (left: number, right: number, top: number) => ({ left, right, top, bottom: 900 });
  expect(coveredBelow([box(0, 1440, 720)], 1440, 900)).toBeCloseTo(0.2);
  // The route's plate in the corner leaves the rider free.
  expect(coveredBelow([box(20, 500, 500), box(0, 1440, 720)], 1440, 900)).toBeCloseTo(0.2);
  expect(coveredBelow([], 1440, 900)).toBe(0);
});

it('raises the picture by half of what is covered: at once at first, then gently', () => {
  const outlook = new Outlook();
  outlook.covered = 0.4;
  expect(outlook.update(0.016)).toBeCloseTo(0.2);
  outlook.covered = 0;
  const next = outlook.update(0.016);
  expect(next).toBeGreaterThan(0.1);
  expect(next).toBeLessThan(0.2);
  for (let i = 0; i < 300; i++) outlook.update(0.016);
  expect(outlook.update(0.016)).toBe(0);
});
