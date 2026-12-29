import { expect, it } from 'vitest';
import { loudness, rideSound, type Motion, type RideSound } from './mapping';
import { LOUDNESS } from './voices';

const at = (kmh: number, cadenceRpm = 0, powerW = 0) =>
  rideSound({ speedMps: kmh / 3.6, cadenceRpm, powerW });

it('is silent when standing still', () => {
  expect(at(0)).toMatchObject({ wind: 0, tyres: 0, chain: 0, freehub: 0 });
});

it('has more wind and more road the faster it goes, but less and less more', () => {
  const speeds = [0, 10, 25, 40, 60, 80].map((kmh) => at(kmh));
  for (const key of ['wind', 'windCutoff', 'tyres', 'tyreTone', 'gritRate'] as const) {
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]![key]).toBeGreaterThan(speeds[i - 1]![key]);
  }
  expect(at(60).wind).toBeCloseTo(1);
  // At a touring pace the wind stays behind the tyres, and a descent isn't much louder.
  expect(LOUDNESS.wind * at(25).wind).toBeLessThan(LOUDNESS.tyres * at(25).tyres);
  expect(at(45).wind / at(25).wind).toBeLessThan(1.5);
  expect(at(80).wind / at(25).wind).toBeLessThan(1.7);
});

it('hears the chain with cadence and effort', () => {
  expect(at(25, 60, 100).chain).toBeLessThan(at(25, 90, 100).chain);
  expect(at(25, 90, 100).chain).toBeLessThan(at(25, 90, 300).chain);
  expect(at(25, 90).linkHz).toBeCloseTo(75);
  expect(at(25, 90).strokeHz).toBeCloseTo(3);
});

it('ticks when rolling without pedalling, and only then', () => {
  expect(at(25).freehub).toBeGreaterThan(0.5);
  expect(at(25, 80).freehub).toBe(0);
  expect(at(0).freehub).toBe(0);
  expect(at(-25).freehub).toBe(0);
  expect(at(60).tickHz / at(30).tickHz).toBeCloseTo(2);
  expect(at(25).tickHz).toBeCloseTo((25 / 3.6 / 2.1) * 18);
});

it('is rougher on chip seal, and else the same', () => {
  const motion = { speedMps: 7, cadenceRpm: 85, powerW: 180 };
  expect(rideSound(motion).chips).toBe(0);
  expect(rideSound({ ...motion, chipped: true })).toEqual({ ...rideSound(motion), chips: 1 });
});

it('blows backward as well as forward', () => {
  expect(at(-40).wind).toBe(at(40).wind);
  expect(at(-40).tyres).toBe(at(40).tyres);
});

it('hands on nothing an audio node could choke on', () => {
  const odd = [NaN, Infinity, -Infinity, -1, 0, 1e9];
  const all: Motion[] = odd.flatMap((a) =>
    odd.flatMap((b) => odd.map((c) => ({ speedMps: a, cadenceRpm: b, powerW: c }))),
  );
  const most: Partial<RideSound> = { wind: 3, tyres: 1.5, chain: 2, freehub: 1.01, windCutoff: 2000, chainTone: 3000 };
  for (const motion of all) {
    const sound = rideSound(motion);
    for (const [key, value] of Object.entries(sound)) {
      expect(Number.isFinite(value) && value >= 0, `${key} ${JSON.stringify(motion)}`).toBe(true);
    }
    for (const [key, value] of Object.entries(most)) {
      expect(sound[key as keyof RideSound]).toBeLessThanOrEqual(value);
    }
    for (const key of ['tickHz', 'chipsTone', 'linkHz', 'strokeHz', 'gritRate'] as const) expect(sound[key]).toBeGreaterThan(0);
  }
});

it('turns the volume into a factor', () => {
  expect([0, 50, 100, 150, -5].map(loudness)).toEqual([0, 0.25, 1, 1, 0]);
});
