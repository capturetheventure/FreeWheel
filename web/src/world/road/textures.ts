import { clamp, hash2, mix, randomStream, smoothstep } from '../noise';

/** Surfaces made of broken stone, and the ways they crack. Everything tiles. */

export interface Heights {
  size: number;
  /** In units of the texture's texels, so slopes come out true. */
  height: Float32Array;
  /** 0.5 is average. */
  brightness: Float32Array;
  /** 0 the bottom between the stones, 1 the top of the highest. */
  top: Float32Array;
}

export interface Chips {
  /** Largest and smallest radius, in texels. There are many more small ones. */
  radius: readonly [number, number];
  /** Total area of stones over area of the texture. They overlap, so 1 still leaves gaps. */
  cover: number;
  /** How far the biggest stand out, in texels. */
  relief: number;
  seed: number;
}

const FACES = 7;

/**
 * Broken stones pressed into a binder. Each is an irregular polygon with a flat,
 * slightly tilted top: that is what makes single stones flash in low sun, where
 * round ones would look like leather.
 */
export function* crushedStone(size: number, chips: Chips): Generator<void, Heights> {
  const random = randomStream(chips.seed);
  const height = new Float32Array(size * size);
  const brightness = new Float32Array(size * size);
  for (let i = 0; i < height.length; i++) {
    if (i % size === 0) yield;
    const sand = hash2(i % size, (i / size) | 0, chips.seed);
    height[i] = 0.16 * chips.relief * sand;
    brightness[i] = 0.2 + 0.16 * sand;
  }
  const [large, small] = chips.radius;
  const normalX = new Float32Array(FACES);
  const normalY = new Float32Array(FACES);
  const reach = new Float32Array(FACES);
  let area = 0;
  for (let stone = 0; area < chips.cover * size * size; stone++) {
    if (stone % 32 === 0) yield;
    // As many times more small stones as sieving a real mix would give.
    const radius = small * (large / small) ** (random() ** 2.2);
    area += Math.PI * radius * radius * 0.8;
    const cx = random() * size;
    const cy = random() * size;
    const turn = random() * 7;
    const long = mix(0.72, 1, random());
    for (let f = 0; f < FACES; f++) {
      const angle = turn + ((f + 0.7 * random()) / FACES) * 2 * Math.PI;
      normalX[f] = Math.cos(angle);
      normalY[f] = Math.sin(angle);
      reach[f] = radius * mix(0.68, 1, random()) * (f % 3 === 0 ? long : 1);
    }
    const proud = chips.relief * (radius / large) ** 0.6 * mix(0.35, 1, random());
    const tiltX = (random() - 0.5) * 0.5;
    const tiltY = (random() - 0.5) * 0.5;
    const bevel = 0.9 + radius * 0.16;
    const shade = 0.3 + 0.5 * random() ** 1.3 + (random() < 0.07 ? 0.24 : 0);
    const box = Math.ceil(radius * 1.25);
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    for (let y = y0 - box; y <= y0 + box; y++) {
      for (let x = x0 - box; x <= x0 + box; x++) {
        const dx = x - cx;
        const dy = y - cy;
        let outside = -Infinity;
        for (let f = 0; f < FACES; f++) {
          outside = Math.max(outside, dx * normalX[f]! + dy * normalY[f]! - reach[f]!);
        }
        if (outside >= 0) continue;
        const i = ((y + size) % size) * size + ((x + size) % size);
        const h = (proud + tiltX * dx + tiltY * dy) * Math.min(1, -outside / bevel);
        if (h <= height[i]!) continue;
        height[i] = h;
        // Dirt and bitumen stay in the grooves and on the broken sides.
        brightness[i] = mix(0.24, shade, smoothstep(0, 1, -outside / bevel));
      }
    }
  }
  const top = height.map((h) => clamp(h / (chips.relief * 0.85), 0, 1));
  return { size, height, brightness, top };
}

// --- Cracks -------------------------------------------------------------------

/** Metres of road that one copy of the crack texture covers, both ways. */
export const CRACKS_SPAN = 8;
/** Distances up to this many metres from a crack are kept. */
export const CRACKS_REACH = 0.07;

/**
 * RGBA8: distance to the nearest long crack, and how bad the road must be for it
 * to show; the same for the fine net of cracks in failing asphalt. Distances
 * stay sharp at any magnification, which a picture of a crack wouldn't.
 */
export function* crackField(size: number): Generator<void, Uint8Array> {
  const data = new Uint8Array(size * size * 4);
  const long = cells(5, 71, 0.95);
  const net = cells(27, 72, 0.85);
  const warpX = waves(73);
  const warpY = waves(74);
  const out = { distance: 0, edge: 0 };
  for (let y = 0; y < size; y++) {
    yield;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const wu = warpX(u, v);
      const wv = warpY(u, v);
      const i = (y * size + x) * 4;
      long(u + wu * 0.021, v + wv * 0.021, out);
      data[i] = pack((out.distance * CRACKS_SPAN) / CRACKS_REACH);
      data[i + 1] = pack(out.edge);
      net(u + wu * 0.006, v + wv * 0.006, out);
      data[i + 2] = pack((out.distance * CRACKS_SPAN) / CRACKS_REACH);
      data[i + 3] = pack(out.edge);
    }
  }
  return data;
}

const pack = (value: number) => Math.round(clamp(value, 0, 1) * 255);

/** Rough waves in about [-1, 1] that repeat with the texture. */
function waves(salt: number): (u: number, v: number) => number {
  const octaves = [11, 29, 71].map((count, k) => {
    const values = Float32Array.from({ length: count * count }, (_, i) =>
      hash2(i % count, (i / count) | 0, salt * 10 + k) * 2 - 1,
    );
    return { count, values, amplitude: 0.55 ** k };
  });
  return (u, v) => {
    let sum = 0;
    for (const { count, values, amplitude } of octaves) {
      const x = u * count;
      const y = v * count;
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const s = smoothstep(0, 1, x - xi);
      const t = smoothstep(0, 1, y - yi);
      const at = (i: number, j: number) => values[(j % count) * count + (i % count)]!;
      sum += amplitude * mix(mix(at(xi, yi), at(xi + 1, yi), s), mix(at(xi, yi + 1), at(xi + 1, yi + 1), s), t);
    }
    return sum;
  };
}

/** Distance to the borders between cells around random points, and a number for each border. */
function cells(count: number, salt: number, jitter: number) {
  const px = new Float32Array(count * count);
  const py = new Float32Array(count * count);
  for (let i = 0; i < px.length; i++) {
    px[i] = 0.5 + jitter * (hash2(i, 0, salt) - 0.5);
    py[i] = 0.5 + jitter * (hash2(i, 1, salt) - 0.5);
  }
  const wrap = (i: number) => ((i % count) + count) % count;
  // Every border is a straight line between two points, so it can be worked out
  // beforehand: its direction, its distance from the point, its number.
  const NEIGHBOURS = 24;
  const lines = new Float32Array(px.length * NEIGHBOURS * 4);
  for (let cell = 0; cell < px.length; cell++) {
    const ci = cell % count;
    const cj = (cell / count) | 0;
    let at = cell * NEIGHBOURS * 4;
    for (let j = -2; j <= 2; j++) {
      for (let i = -2; i <= 2; i++) {
        if (i === 0 && j === 0) continue;
        const other = wrap(cj + j) * count + wrap(ci + i);
        const ex = i + px[other]! - px[cell]!;
        const ey = j + py[other]! - py[cell]!;
        const apart = Math.hypot(ex, ey);
        lines[at++] = ex / apart;
        lines[at++] = ey / apart;
        lines[at++] = apart / 2;
        lines[at++] = hash2(Math.min(cell, other), Math.max(cell, other), salt + 5);
      }
    }
  }
  return (u: number, v: number, out: { distance: number; edge: number }) => {
    const x = u * count;
    const y = v * count;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let nearest = Infinity;
    let ax = 0;
    let ay = 0;
    let id = 0;
    for (let j = yi - 1; j <= yi + 1; j++) {
      const row = wrap(j) * count;
      for (let i = xi - 1; i <= xi + 1; i++) {
        const cell = row + wrap(i);
        const dx = x - i - px[cell]!;
        const dy = y - j - py[cell]!;
        const d = dx * dx + dy * dy;
        if (d < nearest) {
          nearest = d;
          ax = dx;
          ay = dy;
          id = cell;
        }
      }
    }
    let border = Infinity;
    let edge = 0;
    const first = id * NEIGHBOURS * 4;
    for (let at = first; at < first + NEIGHBOURS * 4; at += 4) {
      const d = lines[at + 2]! - ax * lines[at]! - ay * lines[at + 1]!;
      if (d < border) {
        border = d;
        edge = lines[at + 3]!;
      }
    }
    out.distance = Math.max(border, 0) / count;
    out.edge = edge;
  };
}
