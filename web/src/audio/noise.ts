import { randomStream } from '../world/noise';

/*
 * Noise, made once as plain numbers. Each kind ends where it begins, so it can
 * go round without a seam, and each is of another length, so that together
 * they don't repeat for hours.
 */

/** Samples per second. Nothing made of noise here needs what lies above 12 kHz. */
export const NOISE_RATE = 24000;
/** Slow movement needs few numbers; 8000 is the least that every browser takes. */
export const DRIFT_RATE = 8000;
/** Loudness, root mean square, that leaves room for the peaks below 1. Grit is mostly peaks. */
export const NOISE_RMS = 0.18;
export const GRIT_RMS = 0.03;

/** Equal energy in every octave, like most noise outdoors. */
export function pinkNoise(seconds: number, seed: number): Float32Array<ArrayBuffer> {
  const random = randomStream(seed);
  // Paul Kellet's sum of slow filters, which is pink to within a decibel.
  let a = 0, b = 0, c = 0;
  return looped(seconds, () => {
    const white = random() * 2 - 1;
    a = 0.99765 * a + white * 0.099046;
    b = 0.963 * b + white * 0.2965164;
    c = 0.57 * c + white * 1.0526913;
    return a + b + c + white * 0.1848;
  });
}

export function whiteNoise(seconds: number, seed: number): Float32Array<ArrayBuffer> {
  const random = randomStream(seed);
  return looped(seconds, () => random() * 2 - 1);
}

/** Small stones: ticks of all sizes at random moments, `perSecond` on average. */
export function grit(seconds: number, perSecond: number, seed: number): Float32Array<ArrayBuffer> {
  const random = randomStream(seed);
  let ring = 0;
  return looped(seconds, () => {
    // Few are large.
    if (random() < perSecond / NOISE_RATE) ring += 0.2 + 0.8 * random() ** 3;
    ring *= 0.965; // gone within a few milliseconds
    return ring * (random() * 2 - 1);
  }, GRIT_RMS);
}

/**
 * Between -1 and 1, wandering at several speeds at once, from `slowest` turns
 * per second upward. Moves loudness and tone of the wind.
 */
export function drift(seconds: number, slowest: number, seed: number): Float32Array<ArrayBuffer> {
  const random = randomStream(seed);
  const out = new Float32Array(Math.round(seconds * DRIFT_RATE));
  let sum = 0;
  for (let octave = 0; octave < 4; octave++) {
    const share = 0.75 ** octave;
    sum += share;
    const count = Math.max(Math.round(seconds * slowest * 2 ** octave), 2);
    const points = Float32Array.from({ length: count }, () => random() * 2 - 1);
    for (let i = 0; i < out.length; i++) {
      const x = (i / out.length) * count;
      const at = Math.floor(x);
      const t = x - at;
      const from = points[at]!;
      const to = points[(at + 1) % count]!;
      out[i]! += share * (from + (to - from) * t * t * (3 - 2 * t));
    }
  }
  for (let i = 0; i < out.length; i++) out[i]! /= sum;
  return out;
}

const SEAM_S = 0.1;

/** Fades what comes after the end into the beginning, then levels it. */
function looped(seconds: number, next: () => number, loud = NOISE_RMS): Float32Array<ArrayBuffer> {
  const length = Math.round(seconds * NOISE_RATE);
  const seam = Math.round(SEAM_S * NOISE_RATE);
  for (let i = 0; i < seam; i++) next(); // the filters fill up
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = next();
  for (let i = 0; i < seam; i++) {
    const t = ((i + 0.5) / seam) * (Math.PI / 2);
    out[i] = out[i]! * Math.sin(t) + next() * Math.cos(t);
  }
  let mean = 0;
  for (const x of out) mean += x / length;
  let power = 0;
  for (let i = 0; i < length; i++) power += (out[i]! -= mean) ** 2 / length;
  const gain = loud / Math.sqrt(power);
  for (let i = 0; i < length; i++) out[i] = Math.min(Math.max(out[i]! * gain, -1), 1);
  return out;
}

/**
 * One gear shift: the lever clicks, and a moment later the chain lands on the
 * next sprocket. No two are quite alike.
 */
export function shiftClick(rate: number, seed: number): Float32Array<ArrayBuffer> {
  const random = randomStream(seed);
  const out = new Float32Array(Math.round(0.22 * rate));
  const vary = (value: number, by: number) => value * (1 + (random() * 2 - 1) * by);
  const knock = (at: number, level: number, tones: [hz: number, level: number, decay: number][], hiss: number) => {
    const from = Math.round(at * rate);
    let last = 0;
    const parts = tones.map(([hz, l, decay]) => [vary(hz, 0.06), l, vary(decay, 0.15)] as const);
    for (let i = from; i < out.length; i++) {
      const t = (i - from) / rate;
      const start = Math.min(t / 0.0008, 1);
      const white = random() * 2 - 1;
      const bright = white - last; // without the lows
      last = white;
      let x = hiss * bright * Math.exp(-t / 0.0035);
      for (const [hz, l, decay] of parts) x += l * Math.sin(2 * Math.PI * hz * t) * Math.exp(-t / decay);
      out[i]! += level * start * x;
    }
  };
  knock(0.002, 0.4, [[2350, 0.5, 0.004], [3900, 0.3, 0.003]], 0.35);
  knock(vary(0.07, 0.15), 0.6, [[340, 0.5, 0.012], [1480, 0.5, 0.008], [2900, 0.35, 0.006]], 0.4);
  knock(vary(0.105, 0.1), 0.25, [[1900, 0.5, 0.006], [3300, 0.3, 0.004]], 0.4);
  // Rounded off, so that it ends at nothing.
  const tail = Math.round(0.02 * rate);
  for (let i = 0; i < tail; i++) out[out.length - 1 - i]! *= i / tail;
  return out;
}

/**
 * How the surroundings answer a sound, two channels. Trees and hedges scatter
 * it; walls of rock send it back, late and dull.
 */
export function surroundings(
  rate: number,
  { seconds, decay, echoes }: { seconds: number; decay: number; echoes: readonly { at: number; level: number }[] },
  seed: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const side = (own: number) => {
    const random = randomStream(own);
    const out = new Float32Array(Math.round(seconds * rate));
    let dull = 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / rate;
      let level = 0.25 * Math.exp(-t / decay) * Math.min(t / 0.01, 1);
      for (const echo of echoes) {
        const since = t - echo.at;
        if (since > 0) level += echo.level * Math.min(since / 0.03, 1) * Math.exp(-since / 0.09);
      }
      // Air and distance take the highs, more the longer it takes.
      const open = 0.12 + 0.5 * Math.exp(-t / 0.2);
      dull += open * (random() * 2 - 1 - dull);
      out[i] = dull * level * Math.min((seconds - t) / 0.05, 1);
    }
    return out;
  };
  return [side(seed), side(seed + 1)];
}

/** Of each shift there are this many, to choose from. */
export const SHIFTS = 5;
export const SHIFT_RATE = 48000;

const RECIPES = {
  pinkLeft: () => pinkNoise(7.3, 11),
  pinkRight: () => pinkNoise(8.9, 12),
  white: () => whiteNoise(4.7, 13),
  grit: () => grit(6.1, 45, 14),
  driftLeft: () => drift(23, 0.25, 15),
  driftRight: () => drift(19, 0.3, 16),
  ...Object.fromEntries(Array.from({ length: SHIFTS }, (_, i) => [`shift${i}`, () => shiftClick(SHIFT_RATE, 20 + i)])),
} as Record<NoiseName, () => Float32Array<ArrayBuffer>>;

export type NoiseName =
  | 'pinkLeft' | 'pinkRight' | 'white' | 'grit' | 'driftLeft' | 'driftRight' | `shift${number}`;

const made = new Map<NoiseName, Float32Array<ArrayBuffer>>();

/** Made when it is first asked for. */
export function noise(name: NoiseName): Float32Array<ArrayBuffer> {
  let samples = made.get(name);
  if (!samples) made.set(name, (samples = RECIPES[name]()));
  return samples;
}

/** Makes all of it one by one, with room for frames in between, so that nobody has to wait for it. */
export async function prepareNoise(): Promise<void> {
  for (const name of Object.keys(RECIPES) as NoiseName[]) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    noise(name);
  }
}
