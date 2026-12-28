/** Smooth value noise in [-1, 1] on an integer lattice, the same on every run. */
export function noise2(x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const u = fade(x - xi);
  const v = fade(z - zi);
  const a = lattice(xi, zi);
  const b = lattice(xi + 1, zi);
  const c = lattice(xi, zi + 1);
  const d = lattice(xi + 1, zi + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

/** The same in space. */
export function noise3(x: number, y: number, z: number): number {
  const yi = Math.floor(y);
  const v = fade(y - yi);
  // Layers far enough apart in the plane to have nothing in common.
  const layer = (i: number) => noise2(x + i * 157.31, z - i * 113.77);
  const a = layer(yi);
  return a + (layer(yi + 1) - a) * v;
}

/** Several octaves of `noise2`, still roughly in [-1, 1]. */
export function fbm(x: number, z: number, octaves: number): number {
  let sum = 0;
  let amplitude = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * noise2(x, z);
    amplitude *= 0.5;
    // Rotate as well as scale, so the octaves' grids don't line up.
    const rx = 1.6 * x + 1.2 * z + 17.3;
    z = -1.2 * x + 1.6 * z + 9.1;
    x = rx;
  }
  return sum;
}

/** Sharp crests and wide valleys, in [0, 1]: mountains rather than hills. */
export function ridged(x: number, z: number, octaves: number): number {
  let sum = 0;
  let amplitude = 0.55;
  let previous = 1;
  for (let i = 0; i < octaves; i++) {
    const ridge = (1 - Math.abs(noise2(x, z))) ** 2;
    // Detail collects on the crests; valley floors stay smooth.
    sum += amplitude * ridge * previous;
    previous = ridge;
    amplitude *= 0.5;
    const rx = 1.6 * x + 1.2 * z + 5.7;
    z = -1.2 * x + 1.6 * z + 31.9;
    x = rx;
  }
  return Math.min(sum, 1);
}

/** A random number in [0, 1) for a lattice point, the same on every run. */
export function hash2(x: number, z: number, salt = 0): number {
  return hash(Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1) ^ Math.imul(salt + 1, 0x9e3779b1));
}

/** A repeatable stream of random numbers in [0, 1). */
export function randomStream(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    return hash(state);
  };
}

function hash(h: number): number {
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 0x100000000;
}

function fade(t: number): number {
  return t * t * t * (t * (6 * t - 15) + 10);
}

function lattice(x: number, z: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(z, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return ((h >>> 0) / 0xffffffff) * 2 - 1;
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}

/** Unlike in shaders, `lo` may be above `hi`: the step then falls instead of rises. */
export function smoothstep(lo: number, hi: number, x: number): number {
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}
