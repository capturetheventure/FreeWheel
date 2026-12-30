import { describe, expect, it } from 'vitest';
import { QualityGovernor, type TierName } from './quality';

/** A machine and a display. Frames wait for the display, as they do in a browser. */
class Machine {
  readonly governor = new QualityGovernor();
  readonly changes: { at: number; tier: TierName }[] = [];
  now = 0;

  constructor(public display: number) {}

  /** Rides on. `cost` is what a frame takes at each tier, in seconds. */
  ride(seconds: number, cost: Record<TierName, number>): TierName {
    for (const end = this.now + seconds; this.now < end; ) {
      const dt = Math.ceil(cost[this.governor.tier] / this.display - 1e-6) * this.display;
      this.now += dt;
      if (this.governor.frame(dt)) this.changes.push({ at: this.now, tier: this.governor.tier });
    }
    return this.governor.tier;
  }

  idle(frames = 60): void {
    // Building a world delays most frames, but not all of them.
    for (let i = 0; i < frames; i++) this.governor.idle(this.display * (i % 3 === 0 ? 1 : 2));
  }
}

const same = (cost: number) => ({ high: cost, medium: cost, low: cost });
const FAST = same(0.008);
const HZ60 = 1 / 60;
const HZ30 = 1 / 30;

describe('automatic quality', () => {
  it('leaves a machine that keeps up alone, even with hitches', () => {
    const governor = new QualityGovernor();
    for (let i = 0; i < 20_000; i++) governor.frame(i % 10 === 0 ? 0.05 : HZ60);
    expect(governor.tier).toBe('high');
  });

  it('steps down within seconds, only as far as it helps', () => {
    const machine = new Machine(HZ60);
    expect(machine.ride(2, same(0.03))).toBe('high');
    const other = new Machine(HZ60);
    expect(other.ride(20, { high: 0.024, medium: 0.015, low: 0.01 })).toBe('medium');
    expect(other.changes[0]!.at).toBeLessThan(7);
    expect(other.ride(10, same(0.024))).toBe('low');
  });

  it('steps back up when a hard stretch is over', () => {
    const machine = new Machine(HZ60);
    machine.ride(20, { high: 0.03, medium: 0.02, low: 0.012 });
    expect(machine.governor.tier).toBe('low');
    expect(machine.ride(200, FAST)).toBe('high');
  });

  it('does not oscillate where only the lower tier keeps up', () => {
    const machine = new Machine(HZ60);
    const seconds = 3 * 3600;
    const cost = { high: 0.024, medium: 0.012, low: 0.01 };
    machine.ride(seconds, cost);
    const tries = machine.changes.filter(({ tier }) => tier === 'high');
    expect(tries.length).toBeGreaterThan(0);
    expect(tries.length).toBeLessThanOrEqual(4);
    expect(machine.governor.tier).toBe('medium');
  });

  it.each(['known from the start', 'found out on the way'])('accepts a 30 Hz display, %s', (how) => {
    const machine = new Machine(HZ30);
    if (how === 'known from the start') machine.idle();
    machine.ride(60, FAST);
    expect(machine.governor.tier).toBe('high');
    if (how === 'known from the start') expect(machine.changes).toEqual([]);
    const before = machine.changes.length;
    machine.ride(3600, FAST);
    expect(machine.changes).toHaveLength(before);
    // Too slow even for such a display.
    expect(machine.ride(20, { high: 0.05, medium: 0.02, low: 0.02 })).toBe('medium');
  });

  it('copes with a battery saver that comes and goes', () => {
    const machine = new Machine(HZ60);
    machine.idle();
    machine.ride(60, FAST);
    machine.display = HZ30;
    expect(machine.ride(60, FAST)).toBe('high');
    machine.display = HZ60;
    machine.ride(10, FAST);
    expect(machine.ride(20, { high: 0.03, medium: 0.012, low: 0.01 })).toBe('medium');
  });

  it('stays at the lowest tier on a machine that is slow anyway but gains from it', () => {
    const machine = new Machine(HZ60);
    expect(machine.ride(60, { high: 0.09, medium: 0.06, low: 0.04 })).toBe('low');
    expect(machine.changes).toHaveLength(2);
  });

  it.each([8, 5, 3, 1.5])('is at the lowest tier within 20 seconds at %d fps', (fps) => {
    const machine = new Machine(HZ60);
    // Building the world was just as slow, which says nothing about the display.
    for (let i = 0; i < 60; i++) machine.governor.idle(1 / fps);
    machine.ride(20, { high: 1 / fps, medium: 0.9 / fps, low: 0.8 / fps });
    expect(machine.changes.map(({ tier }) => tier)).toEqual(['medium', 'low']);
  });

  it.each([15, 17, 19, 22])('does not take a slow loading for a slow display, at %d fps', (fps) => {
    const governor = new QualityGovernor();
    for (let i = 0; i < 60; i++) governor.idle(0.1);
    for (let i = 0; i < 20 * fps; i++) governor.frame(1 / fps);
    expect(governor.tier).not.toBe('high');
  });

  it('stays there when even that gains nothing', () => {
    const machine = new Machine(HZ60);
    machine.ride(600, same(0.3));
    expect(machine.changes.map(({ tier }) => tier)).toEqual(['medium', 'low']);
  });

  it('forgives a few long hitches in a row', () => {
    const governor = new QualityGovernor();
    for (let i = 0; i < 20_000; i++) governor.frame(i % 600 < 6 ? 0.5 : HZ60);
    expect(governor.tier).toBe('high');
  });

  it('ignores a hidden tab', () => {
    const governor = new QualityGovernor();
    for (let i = 0; i < 2000; i++) governor.frame(1);
    expect(governor.tier).toBe('high');
  });
});
