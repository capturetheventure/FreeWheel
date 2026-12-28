import { expect, it } from 'vitest';
import { randomStream } from '../world/noise';
import type { Shoreline } from '../world/shoreline';
import { seaSound, untilNextWave, waveOf } from './waves';

const beach: Shoreline = { away: 50, height: 5, rocky: 0, side: 1 };

it('is louder and clearer the nearer and lower the road is', () => {
  const places: Shoreline[] = [beach, { ...beach, away: 100 }, { ...beach, away: 100, height: 80 }, { ...beach, away: 400, height: 80 }];
  const sounds = places.map(seaSound);
  for (let i = 1; i < sounds.length; i++) {
    for (const key of ['breakers', 'breakersCutoff', 'murmur'] as const) {
      expect(sounds[i]![key], key).toBeLessThan(sounds[i - 1]![key]);
    }
  }
  // Far off the single waves are lost in the murmur, which is always there.
  const [near, far] = [sounds[0]!, sounds.at(-1)!];
  expect(far.breakers / near.breakers).toBeLessThan(0.15);
  expect(far.murmur / near.murmur).toBeGreaterThan(0.4);
});

it('comes from the side of the sea, but not from there alone', () => {
  expect(seaSound(beach).side).toBeGreaterThan(0.2);
  expect(seaSound(beach).side).toBeLessThan(0.7);
  expect(seaSound({ ...beach, side: -1 }).side).toBe(-seaSound(beach).side);
});

it('hands on nothing an audio node could choke on', () => {
  for (const odd of [NaN, Infinity, -Infinity, -5, 0, 1e9]) {
    for (const place of [{ away: odd }, { height: odd }, { side: odd }, { away: odd, height: odd, side: odd }]) {
      const { breakers, breakersCutoff, murmur, side } = seaSound({ ...beach, ...place });
      for (const level of [breakers, murmur]) expect(level >= 0 && level < 1.5).toBe(true);
      expect(breakersCutoff > 100 && breakersCutoff < 9000).toBe(true);
      expect(Math.abs(side)).toBeLessThanOrEqual(1);
    }
  }
  expect(seaSound().murmur).toBeGreaterThan(0);
});

it('makes waves that swell, break and run out, each another one', () => {
  const random = randomStream(4);
  const waves = Array.from({ length: 300 }, (_, i) => waveOf(random, (i % 3) / 2));
  expect(new Set(waves.map((wave) => JSON.stringify(wave))).size).toBe(300);
  for (const { lasts, body, foam, from, to } of waves) {
    for (const turns of [body, foam]) {
      expect(turns[0]).toMatchObject({ at: 0, level: 0 });
      expect(turns.at(-1)).toMatchObject({ at: lasts, level: 0 });
      for (let i = 1; i < turns.length; i++) expect(turns[i]!.at).toBeGreaterThan(turns[i - 1]!.at);
      for (const { level, hz } of turns) {
        expect(level >= 0 && level <= 1).toBe(true);
        expect(hz > 80 && hz < 6000).toBe(true);
      }
      // Not a car going by, which gets louder and quieter alike: it falls suddenly and takes its time to go.
      const top = turns.reduce((a, b) => (b.level > a.level ? b : a));
      const before = turns[turns.indexOf(top) - 1]!;
      expect(lasts - top.at).toBeGreaterThan(3 * (top.at - before.at));
    }
    expect(Math.max(Math.abs(from), Math.abs(to))).toBeLessThanOrEqual(1);
    expect(lasts).toBeLessThan(13);
  }
});

it('has little foam on rock', () => {
  const foam = (rocky: number) => {
    const random = randomStream(6);
    return Array.from({ length: 200 }, () => waveOf(random, rocky).foam.at(-2)!.level).reduce((a, b) => a + b);
  };
  expect(foam(1)).toBeLessThan(foam(0) / 3);
});

it('waits for the next wave neither always alike nor long', () => {
  const random = randomStream(8);
  const waits = Array.from({ length: 1000 }, () => untilNextWave(7, random));
  expect(Math.min(...waits)).toBeGreaterThan(3);
  expect(Math.max(...waits)).toBeLessThan(11);
  expect(Math.max(...waits) - Math.min(...waits)).toBeGreaterThan(4);
});
