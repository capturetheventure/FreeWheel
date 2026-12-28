import { Vector3 } from 'three/webgpu';
import { expect, it } from 'vitest';
import { freeShare, type Crown } from './crowns';

const from = new Vector3(0, 1, 0);
const to = new Vector3(10, 3, 0);
const tree = (change: Partial<Crown> = {}): Crown => ({ x: 8, z: 0, bottom: 0, top: 15, radius: 2, ...change });

it('ends where the first plant on the way begins', () => {
  expect(freeShare(from, to, [], 0)).toBe(1);
  expect(freeShare(from, to, [tree()], 0)).toBeCloseTo(0.6);
  expect(freeShare(from, to, [tree()], 1)).toBeCloseTo(0.5);
  expect(freeShare(from, to, [tree(), tree({ x: 6 })], 0)).toBeCloseTo(0.4);
});

it('passes under a crown as far as it hangs down', () => {
  expect(freeShare(from, to, [tree({ bottom: 4 })], 0)).toBe(1);
  expect(freeShare(from, to, [tree({ bottom: 2.6 })], 0)).toBeCloseTo(0.8); // rises into it
  const down = new Vector3(10, 1, 0);
  expect(freeShare(from, down, [tree({ bottom: 0.5 })], 0)).toBeCloseTo(0.6);
  expect(freeShare(from, down, [tree({ bottom: 1.5 })], 0)).toBe(1);
});

it('takes no notice of what is beside, behind, beyond, below or around it', () => {
  const others = [
    tree({ z: 2.1 }), tree({ x: -4 }), tree({ x: 13 }), tree({ top: 1.5 }), tree({ x: 1, radius: 4 }),
  ];
  expect(freeShare(from, to, others, 0)).toBe(1);
  expect(freeShare(from, from, [tree()], 0)).toBe(1);
});
