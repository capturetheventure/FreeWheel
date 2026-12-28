/* What can be said about sound without ears. For tests only. */

export const db = (factor: number): number => 20 * Math.log10(Math.max(factor, 1e-9));

export function peak(samples: Float32Array): number {
  let most = 0;
  for (const x of samples) most = Math.max(most, Math.abs(x));
  return most;
}

export function rms(samples: Float32Array): number {
  let sum = 0;
  for (const x of samples) sum += x * x;
  return Math.sqrt(sum / samples.length);
}

/** The mean, which should be nothing. */
export function dc(samples: Float32Array): number {
  let sum = 0;
  for (const x of samples) sum += x;
  return sum / samples.length;
}

const SIZE = 4096;

/** Average power per frequency bin of `rate / SIZE` hertz. */
export function spectrum(samples: Float32Array): Float64Array {
  const power = new Float64Array(SIZE / 2);
  let windows = 0;
  for (let from = 0; from + SIZE <= samples.length; from += SIZE / 2, windows++) {
    const re = new Float64Array(SIZE);
    const im = new Float64Array(SIZE);
    for (let i = 0; i < SIZE; i++) re[i] = samples[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
    fourier(re, im);
    for (let i = 0; i < SIZE / 2; i++) power[i]! += re[i]! ** 2 + im[i]! ** 2;
  }
  return power.map((p) => p / windows);
}

/** Loudness between pairs of frequencies, in decibels. Only the differences mean something. */
export function bands(samples: Float32Array, rate: number, edges: readonly (readonly [number, number])[]): number[] {
  const power = spectrum(samples);
  return edges.map(([low, high]) => {
    let sum = 0;
    for (let i = 1; i < power.length; i++) {
      const hz = (i * rate) / SIZE;
      if (hz >= low && hz < high) sum += power[i]!;
    }
    return 10 * Math.log10(sum + 1e-20);
  });
}

const SHORT = 512;
/** Above all that is made of noise here (`NOISE_RATE`), hertz. */
const EMPTY = 14000;

/**
 * The most click-like moment. A step in a sound reaches up to the highest
 * frequencies, where the ride has next to nothing: `ratio` is how far any
 * hundredth of a second rises there above the others within 80 ms.
 */
export function sharpest(samples: Float32Array, rate: number): { ratio: number; at: number } {
  const hop = SHORT / 2;
  const highs: number[] = [];
  const first = Math.ceil((EMPTY / rate) * SHORT);
  for (let from = 0; from + SHORT <= samples.length; from += hop) {
    const re = new Float64Array(SHORT);
    const im = new Float64Array(SHORT);
    for (let i = 0; i < SHORT; i++) re[i] = samples[from + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SHORT));
    fourier(re, im);
    let sum = 1e-9; // far below what can be heard
    for (let i = first; i < SHORT / 2; i++) sum += re[i]! ** 2 + im[i]! ** 2;
    highs.push(Math.sqrt(sum));
  }
  let found = { ratio: 0, at: 0 };
  highs.forEach((high, w) => {
    let usual = 0;
    for (let k = Math.max(w - 16, 0); k < Math.min(w + 17, highs.length); k++) {
      if (Math.abs(k - w) > 2) usual = Math.max(usual, highs[k]!);
    }
    if (high / usual > found.ratio) found = { ratio: high / usual, at: (w * hop) / rate };
  });
  return found;
}

/** How much the sharp part of a sound comes and goes `hz` times per second; 0 is not at all. */
export function pulse(samples: Float32Array, rate: number, hz: number): number {
  let re = 0, im = 0, sum = 0;
  for (let i = 0; i + 2 < samples.length; i++) {
    const edge = Math.abs(samples[i]! - 2 * samples[i + 1]! + samples[i + 2]!);
    re += edge * Math.cos((2 * Math.PI * hz * i) / rate);
    im += edge * Math.sin((2 * Math.PI * hz * i) / rate);
    sum += edge;
  }
  return Math.hypot(re, im) / sum;
}

/** In place; the length has to be a power of two. */
function fourier(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const step = (-2 * Math.PI) / size;
    for (let from = 0; from < n; from += size) {
      for (let k = 0; k < size / 2; k++) {
        const c = Math.cos(step * k);
        const s = Math.sin(step * k);
        const a = from + k;
        const b = a + size / 2;
        const x = re[b]! * c - im[b]! * s;
        const y = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a]! += x;
        im[a]! += y;
      }
    }
  }
}
