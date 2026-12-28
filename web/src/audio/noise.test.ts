import { expect, it } from 'vitest';
import { bands, dc, peak, rms } from './measure';
import { drift, grit, GRIT_RMS, NOISE_RATE, NOISE_RMS, pinkNoise, shiftClick, surroundings, whiteNoise } from './noise';

const KINDS = { pink: pinkNoise(4, 1), white: whiteNoise(4, 1), grit: grit(4, 45, 1) };

it('makes noise that is level, centred and unclipped', () => {
  for (const [name, noise] of Object.entries(KINDS)) {
    expect(Math.abs(dc(noise)), name).toBeLessThan(1e-3);
    expect(rms(noise) / (name === 'grit' ? GRIT_RMS : NOISE_RMS), name).toBeCloseTo(1, 1);
    expect(peak(noise), name).toBeLessThan(1);
  }
});

it('has pink noise with the same energy in every octave, unlike white', () => {
  const octaves = [125, 250, 500, 1000, 2000, 4000].map((hz) => [hz, hz * 2] as const);
  const pink = bands(KINDS.pink, NOISE_RATE, octaves);
  expect(Math.max(...pink) - Math.min(...pink)).toBeLessThan(2.5);
  const white = bands(KINDS.white, NOISE_RATE, octaves);
  expect(white.at(-1)! - white[0]!).toBeGreaterThan(12);
});

it('goes round without a seam', () => {
  const steps = (x: Float32Array) => Array.from({ length: x.length - 1 }, (_, i) => Math.abs(x[i + 1]! - x[i]!));
  for (const noise of [KINDS.pink, KINDS.white, drift(5, 0.4, 3)]) {
    const seam = Math.abs(noise[0]! - noise.at(-1)!);
    expect(seam).toBeLessThanOrEqual(steps(noise).reduce((a, b) => Math.max(a, b)));
  }
  // A drift is smooth, also there.
  const slow = drift(5, 0.4, 3);
  expect(Math.abs(slow[0]! - slow.at(-1)!)).toBeLessThan(2e-3);
  expect(peak(slow)).toBeLessThanOrEqual(1);
});

it('makes shifts that are short, start and end at nothing, and differ', () => {
  const clicks = [1, 2, 3].map((seed) => shiftClick(48000, seed));
  for (const click of clicks) {
    expect(click.length / 48000).toBeLessThan(0.25);
    expect(peak(click)).toBeLessThan(1);
    expect(Math.abs(click[0]!)).toBeLessThan(1e-3);
    expect(Math.abs(click.at(-1)!)).toBeLessThan(1e-3);
  }
  expect(clicks[0]).not.toEqual(clicks[1]);
});

it('makes surroundings that fade away', () => {
  for (const side of surroundings(48000, { seconds: 1, decay: 0.15, echoes: [] }, 1)) {
    expect(rms(side.subarray(-4800))).toBeLessThan(rms(side.subarray(0, 4800)) / 20);
  }
});
