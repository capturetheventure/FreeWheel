import { describe, expect, it } from 'vitest';
import type { Roo } from './mobs';
import { FORGETS, Kangaroo } from './roo';

const LENGTH = 85;
/** Beside a road along x = 0, facing it; the way out leads straight away from it. */
const home = (z = 0): Roo => ({
  x: 12, z, away: 12, heading: -Math.PI / 2, size: 0.9, tone: 0.5,
  track: Float32Array.from({ length: (LENGTH + 1) * 2 }, (_, i) => (i % 2 ? z : 12 + i / 2)),
});
const mob = (count = 5) => Array.from({ length: count }, (_, k) => new Kangaroo(home(k * 3), k));
const flat = () => 0;
const DT = 1 / 30;

/** Lets time pass; those that take fright startle the others, as in a world. */
function pass(roos: readonly Kangaroo[], seconds: number, visitor: (t: number) => { x: number; z: number }, each?: (t: number) => void): void {
  for (let t = 0; t < seconds; t += DT) {
    const startled = roos.map((roo) => roo.update(DT, visitor(t), flat)).some(Boolean);
    if (startled) for (const roo of roos) roo.startle();
    each?.(t);
  }
}
const farAway = () => ({ x: 0, z: 1000 });
/** Someone on a bike, from 120 m before to 120 m behind. */
const cyclist = (t: number) => ({ x: 0, z: 120 - 8 * t });

describe('a mob beside the road', () => {
  it('stays where it is as long as nobody comes', () => {
    const roos = mob();
    pass(roos, 60, farAway, () => {
      for (const roo of roos) expect([roo.mood, roo.x, roo.z]).toEqual(['feeding', roo.home.x, roo.home.z]);
    });
  });

  it('looks up first, then leaves, one after the other', () => {
    const roos = mob();
    const looked = new Map<Kangaroo, number>();
    const left = new Map<Kangaroo, number>();
    pass(roos, 20, cyclist, (t) => {
      for (const roo of roos) {
        if (roo.mood === 'alert' && !looked.has(roo)) looked.set(roo, t);
        if (roo.mood === 'fleeing' && !left.has(roo)) left.set(roo, t);
      }
    });
    expect(looked.size).toBe(5);
    expect(left.size).toBe(5);
    for (const roo of roos) expect(left.get(roo)! - looked.get(roo)!).toBeGreaterThan(0.8);
    const times = [...left.values()];
    expect(new Set(times.map((t) => t.toFixed(1))).size).toBeGreaterThan(2);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(2.5);
  });

  it('only gets further from the road, keeps to its way, and stops at the end of it', () => {
    const roos = mob();
    const before = roos.map((roo) => roo.x);
    pass(roos, 40, cyclist, () => {
      roos.forEach((roo, k) => {
        expect(roo.x).toBeGreaterThanOrEqual(before[k]! - 1e-6);
        expect(roo.x - before[k]!).toBeLessThan(0.35);
        expect(roo.z).toBeCloseTo(roo.home.z);
        before[k] = roo.x;
      });
    });
    for (const roo of roos) {
      expect(roo.hops).toBe(false);
      expect(roo.x).toBeGreaterThan(12 + LENGTH - 6);
      expect(roo.x).toBeLessThanOrEqual(12 + LENGTH);
    }
  });

  it('comes back once they have gone, for the next lap', () => {
    const roos = mob();
    pass(roos, 40, cyclist);
    pass(roos, 30 + FORGETS.seconds + LENGTH / 2, farAway);
    for (const roo of roos) {
      expect(roo.mood).toBe('feeding');
      expect(Math.hypot(roo.x - roo.home.x, roo.z - roo.home.z)).toBeLessThan(0.5);
      expect(Math.abs(Math.sin((roo.heading - roo.home.heading) / 2))).toBeLessThan(0.2);
    }
    pass(roos, 20, cyclist);
    for (const roo of roos) expect(roo.along).toBeGreaterThan(20);
  });

  it('is where it belongs at once after a jump', () => {
    const roos = mob();
    pass(roos, 16, cyclist);
    for (const roo of roos) {
      roo.reset();
      roo.update(DT, farAway(), flat);
      expect([roo.mood, roo.x, roo.z, roo.heading]).toEqual(['feeding', roo.home.x, roo.home.z, roo.home.heading]);
    }
  });
});
