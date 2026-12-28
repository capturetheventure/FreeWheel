import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NearestFilter,
  RepeatWrapping,
} from 'three/webgpu';
import { FIELD_TABLE, fieldTable } from './landcover';
import { clamp, hash2, mix, randomStream, smoothstep } from './noise';
import { crackField, crushedStone, type Heights } from './road/textures';
import { atOnce } from './slices';

/**
 * Every texture is generated here. Surface textures are packed to need just
 * one lookup each: red and green are the normal's slope, blue is brightness
 * (0.5 is average, the material supplies the colour), alpha is extra detail
 * described at each one. `assets.ts` can replace them with photographs.
 */
export interface WorldTextures {
  /** Four unrelated noises, from fine speckle (red) to broad blotches (alpha). */
  noise: DataTexture;
  /** Alpha: height, from the grooves between the stones to the tops of the highest. */
  asphalt: DataTexture;
  /** Alpha: height, as for asphalt. */
  gravel: DataTexture;
  /** How unevenly asphalt is laid, from a hand's width to a metre. Alpha: where water would stand. */
  swell: DataTexture;
  /** Distances to cracks, see `road/textures.ts`. */
  cracks: DataTexture;
  /** Grass and soil from above. Alpha: bare soil. */
  turf: DataTexture;
  /** Alpha: cracks. */
  rock: DataTexture;
  /** Broken limestone in level beds, seen from the front. Alpha: how open the cracks are. */
  limestone: DataTexture;
  bark: DataTexture;
  /** Random numbers per field, see `landcover.ts`. */
  fields: DataTexture;
  dispose(): void;
}

/** Width and height of surface and leaf textures. */
export const SIZE = 512;

/** They take up to a few tenths of a second each, so they can be interrupted between any two rows. */
const MAKERS: Record<keyof Omit<WorldTextures, 'dispose'>, () => Generator<void, DataTexture>> = {
  noise: () => createNoise(),
  // 1.2 m of road: stones of 3 to 11 mm.
  asphalt: () => packStone(crushedStone(1024, { radius: [4.8, 1.3], cover: 1.05, relief: 1.5, seed: 1 })),
  // 1.5 m of shoulder: 6 to 45 mm.
  gravel: () => packStone(crushedStone(1024, { radius: [15, 2], cover: 1.7, relief: 7, seed: 11 })),
  swell: () => createSurface(5.5, (u, v) => {
    const height = periodicFbm(u, v, 5, 6, 61);
    const blotch = periodicFbm(u, v, 9, 4, 62);
    return {
      height,
      brightness: 0.5 + 1.5 * (blotch - 0.5) + 0.5 * (value(u, v, 170, 63) - 0.5),
      extra: 0.5 + 2.2 * (0.5 - periodicFbm(u, v, 5, 3, 61)),
    };
  }),
  *cracks() {
    return repeating(yield* crackField(1024), 1024);
  },
  turf: () => createSurface(2.2, (u, v) => {
    // Clumps of blades: noise stretched in directions that change from place to place.
    const clump = worley(u, v, 22, 21);
    const blades = mix(value2(u, v, 220, 40, 22), value2(u, v, 40, 220, 23), clump.id);
    const patch = periodicFbm(u, v, 5, 4, 24);
    const tuft = 1 - smoothstep(0, 0.8, clump.distance);
    return {
      height: blades * 0.5 + tuft * 0.6,
      brightness: 0.2 + 0.34 * blades + 0.22 * tuft + 0.2 * patch,
      extra: smoothstep(0.5, 0.75, patch) * (1 - tuft * 0.6),
    };
  }),
  rock: () => createSurface(3.4, (u, v) => {
    const block = worley(u, v, 9, 31);
    const small = worley(u, v, 34, 32);
    const rough = periodicFbm(u, v, 8, 5, 33);
    const crack = smoothstep(0.12, 0, block.border) * 0.8 + smoothstep(0.1, 0, small.border) * 0.3;
    return {
      height: rough * 1.4 + block.id * 0.5 - crack * 0.7,
      brightness: clamp(0.26 + 0.42 * rough + 0.14 * block.id - 0.25 * crack, 0, 1),
      extra: clamp(crack, 0, 1),
    };
  }),
  limestone: () => createSurface(3, limestoneWall()),
  bark: () => createSurface(3, (u, v) => {
    const fissure = Math.abs(value2(u + 0.02 * value(u, v, 6, 41), v, 26, 5, 42) * 2 - 1);
    const plate = value2(u, v, 60, 30, 43);
    return {
      height: fissure + plate * 0.3,
      brightness: 0.18 + 0.5 * fissure + 0.24 * plate,
      extra: fissure,
    };
  }),
  *fields() {
    return createFieldTexture();
  },
};

export const TEXTURE_COUNT = Object.keys(MAKERS).length;

/**
 * A broken face of rock: blocks that stand out or back and lean their own way,
 * smaller ones in them, cracks where they part, and beds that run through all
 * of it. It looks the same from near and far, so it is used in several sizes.
 */
function limestoneWall(): (u: number, v: number) => Texel {
  const random = randomStream(977);
  const beds: { from: number; to: number; out: number }[] = [];
  let sum = 0;
  for (let i = 0; i < 9; i++) beds.push({ from: sum, to: (sum += 0.3 + random() ** 2 * 1.5), out: random() });
  for (const bed of beds) {
    bed.from /= sum;
    bed.to /= sum;
  }
  /** Blocks `across` by `down` to a tile: height, and how close the next one is. */
  const blocks = (u: number, v: number, across: number, down: number, salt: number) => {
    const fx = u * across;
    const fy = v * down;
    const [xi, yi] = [Math.floor(fx), Math.floor(fy)];
    let [nearest, second, height] = [9, 9, 0];
    for (let j = yi - 1; j <= yi + 1; j++) {
      for (let i = xi - 1; i <= xi + 1; i++) {
        const ci = ((i % across) + across) % across;
        const cj = ((j % down) + down) % down;
        const dx = fx - i - hash2(ci, cj, salt);
        const dy = fy - j - hash2(ci, cj, salt + 1);
        // Closer to boxes than to bubbles.
        const d = Math.max(Math.abs(dx), Math.abs(dy)) + 0.35 * Math.min(Math.abs(dx), Math.abs(dy));
        if (d < nearest) {
          second = nearest;
          nearest = d;
          height = hash2(ci, cj, salt + 2) + dx * (hash2(ci, cj, salt + 3) - 0.5) + dy * (hash2(ci, cj, salt + 4) - 0.5) * 0.7;
        } else if (d < second) second = d;
      }
    }
    return { height, edge: second - nearest };
  };
  return (u, v) => {
    const wu = u + 0.05 * (periodicFbm(u, v, 4, 3, 81) - 0.5) + 0.012 * (value(u, v, 31, 82) - 0.5);
    const wv = v + 0.06 * (periodicFbm(u, v, 3, 4, 83) - 0.5) + 0.01 * (value(u, v, 37, 84) - 0.5);
    const large = blocks(wu, wv, 6, 4, 90);
    const small = blocks(wu, wv, 17, 11, 95);
    const at = wv - Math.floor(wv);
    const bed = beds.find((b) => at < b.to) ?? beds.at(-1)!;
    const level = Math.min(at - bed.from, bed.to - at);
    const rough = periodicFbm(u, v, 14, 5, 85);
    const flutes = value2(wu, wv, 44, 4, 86);
    const some = periodicFbm(u, v, 5, 2, 87);
    const crack = Math.max(
      smoothstep(0.07, 0.01, large.edge) * smoothstep(0.35, 0.6, some),
      smoothstep(0.11, 0.01, small.edge) * smoothstep(0.62, 0.4, some) * 0.7,
      smoothstep(0.007, 0.001, level) * (0.25 + 0.55 * bed.out),
    );
    const height = large.height * 1.5 + small.height * 0.6 + bed.out * 0.7 + rough * 1.1 + flutes * 0.35 - crack * 0.8;
    return {
      height,
      brightness: 0.24 + 0.36 * rough + 0.1 * large.height + 0.09 * small.height + 0.07 * flutes - 0.24 * crack,
      extra: crack,
    };
  };
}

/** `made` is called after each of `TEXTURE_COUNT` textures. */
export function* createTextures(made = () => {}): Generator<void, WorldTextures> {
  const textures = {} as Record<keyof typeof MAKERS, DataTexture>;
  for (const name of Object.keys(MAKERS) as (keyof typeof MAKERS)[]) {
    textures[name] = yield* MAKERS[name]();
    made();
  }
  return {
    ...textures,
    dispose() {
      for (const texture of Object.values(textures)) texture.dispose();
    },
  };
}

function repeating(data: Uint8Array, size: number): DataTexture {
  const texture = new DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8; // the ground is seen at a very shallow angle
  texture.needsUpdate = true;
  return texture;
}

function* createNoise(): Generator<void, DataTexture> {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    yield;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const at = (y * size + x) * 4;
      data[at] = 255 * (0.5 * value(u, v, 128, 51) + 0.5 * value(u, v, 256, 52));
      data[at + 1] = 255 * periodicFbm(u, v, 16, 4, 53);
      data[at + 2] = 255 * periodicFbm(u, v, 5, 5, 54);
      data[at + 3] = 255 * smoothstep(0.25, 0.75, periodicFbm(u, v, 3, 5, 55));
    }
  }
  return repeating(data, size);
}

function createFieldTexture(): DataTexture {
  const texture = new DataTexture(fieldTable, FIELD_TABLE, FIELD_TABLE);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

interface Texel {
  height: number;
  brightness: number;
  extra: number;
}

/** `relief` is how strongly heights tilt the normal. */
function* createSurface(relief: number, at: (u: number, v: number) => Texel): Generator<void, DataTexture> {
  const heights = new Float32Array(SIZE * SIZE);
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    yield;
    for (let x = 0; x < SIZE; x++) {
      const texel = at(x / SIZE, y / SIZE);
      const i = y * SIZE + x;
      heights[i] = texel.height;
      data[i * 4 + 2] = clamp(texel.brightness, 0, 1) * 255;
      data[i * 4 + 3] = clamp(texel.extra, 0, 1) * 255;
    }
  }
  yield* packSlopes(heights, SIZE, relief, data);
  return repeating(data, SIZE);
}

/** Puts the normals of a tiling height field into red and green. */
function* packSlopes(heights: Float32Array, size: number, relief: number, data: Uint8Array): Generator<void, void> {
  for (let y = 0; y < size; y++) {
    if (y % 8 === 0) yield;
    const row = y * size;
    const above = ((y + 1) % size) * size;
    const below = ((y + size - 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const sx = (heights[row + ((x + size - 1) % size)]! - heights[row + ((x + 1) % size)]!) * relief;
      const sy = (heights[below + x]! - heights[above + x]!) * relief;
      const length = Math.hypot(sx, sy, 1);
      const i = (row + x) * 4;
      data[i] = (sx / length) * 127 + 128;
      data[i + 1] = (sy / length) * 127 + 128;
    }
  }
}

function* packStone(stones: Generator<void, Heights>): Generator<void, DataTexture> {
  const { size, height, brightness, top } = yield* stones;
  const data = new Uint8Array(size * size * 4);
  // Around the average, so that the material's colour is the road's.
  let sum = 0;
  for (const b of brightness) sum += b;
  const average = sum / brightness.length;
  for (let i = 0; i < height.length; i++) {
    if (i % (size * 8) === 0) yield;
    data[i * 4 + 2] = clamp((brightness[i]! / average) * 0.5, 0, 1) * 255;
    data[i * 4 + 3] = top[i]! * 255;
  }
  yield* packSlopes(height, size, 0.5, data);
  return repeating(data, size);
}

// --- Noise that repeats at the texture's edges, all in [0, 1] ----------------

function value(u: number, v: number, cells: number, salt: number): number {
  return value2(u, v, cells, cells, salt);
}

function value2(u: number, v: number, across: number, down: number, salt: number): number {
  const fx = (u - Math.floor(u)) * across;
  const fy = (v - Math.floor(v)) * down;
  const xi = Math.floor(fx);
  const yi = Math.floor(fy);
  const s = smoothstep(0, 1, fx - xi);
  const t = smoothstep(0, 1, fy - yi);
  const at = (i: number, j: number) => hash2(i % across, j % down, salt);
  return mix(mix(at(xi, yi), at(xi + 1, yi), s), mix(at(xi, yi + 1), at(xi + 1, yi + 1), s), t);
}

function periodicFbm(u: number, v: number, cells: number, octaves: number, salt: number): number {
  let sum = 0;
  let amplitude = 0.5;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * value(u, v, cells << i, salt + i * 17);
    total += amplitude;
    amplitude *= 0.55;
  }
  return sum / total;
}

/** Nearest of one random point per cell: distance, distance to the border, and a random id. */
function worley(u: number, v: number, cells: number, salt: number) {
  const fx = u * cells;
  const fy = v * cells;
  const xi = Math.floor(fx);
  const yi = Math.floor(fy);
  let nearest = 9;
  let second = 9;
  let id = 0;
  for (let j = yi - 1; j <= yi + 1; j++) {
    for (let i = xi - 1; i <= xi + 1; i++) {
      const ci = (i + cells) % cells;
      const cj = (j + cells) % cells;
      const d = Math.hypot(
        i + hash2(ci, cj, salt) - fx,
        j + hash2(ci, cj, salt + 1000) - fy,
      );
      if (d < nearest) {
        second = nearest;
        nearest = d;
        id = hash2(ci, cj, salt + 2000);
      } else if (d < second) second = d;
    }
  }
  return { distance: nearest, border: second - nearest, id };
}

// --- Leaves -------------------------------------------------------------------

export const FOLIAGES = ['broad', 'small', 'needles', 'tufts'] as const;
export type Foliage = (typeof FOLIAGES)[number];

/**
 * A spray of leaves on a transparent ground. Red is brightness, green a shift
 * of hue; the species supplies the colour. The spray grows from the bottom
 * middle upwards.
 */
export function* createLeafTexture(foliage: Foliage): Generator<void, DataTexture> {
  const { data } = yield* paintLeaves(foliage);
  return cutout(data, yield* coverageMipmaps(data, SIZE));
}

export function* paintLeaves(foliage: Foliage, size = SIZE): Generator<void, { data: Uint8Array; size: number }> {
  const random = randomStream(foliage.length * 7919);
  const bright = new Float32Array(size * size).fill(0.45);
  const hue = new Float32Array(size * size).fill(0.5);
  const tilt = new Float32Array(size * size).fill(0.5);
  const alpha = new Float32Array(size * size);

  /** One leaf: a pointed oval from its stalk at (x, y), in fractions of the texture. */
  const leaf = (
    x: number,
    y: number,
    angle: number,
    length: number,
    width: number,
    light: number,
    tone: number,
  ) => {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const reach = length + width;
    const lean = random();
    const x0 = Math.max(Math.floor((x - reach) * size), 0);
    const x1 = Math.min(Math.ceil((x + reach) * size), size - 1);
    const y0 = Math.max(Math.floor((y - reach) * size), 0);
    const y1 = Math.min(Math.ceil((y + reach) * size), size - 1);
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = (px + 0.5) / size - x;
        const dy = (py + 0.5) / size - y;
        const along = (dx * sin + dy * cos) / length;
        if (along <= 0 || along >= 1) continue;
        const across = dx * cos - dy * sin;
        const half = width * Math.sin(Math.PI * along ** 0.75);
        const inside = clamp((half - Math.abs(across)) * size + 0.5, 0, 1);
        if (inside === 0) continue;
        const i = py * size + px;
        // One half of a leaf always catches more light; the rib is paler.
        const fold = across > 0 ? 1.14 : 0.88;
        const rib = Math.abs(across) < width * 0.09 ? 1.15 : 1;
        bright[i] = mix(bright[i]!, light * fold * rib, inside);
        hue[i] = mix(hue[i]!, tone, inside);
        tilt[i] = mix(tilt[i]!, lean, inside);
        alpha[i] = Math.max(alpha[i]!, inside);
      }
    }
  };

  if (foliage === 'needles') {
    // A spruce branch: side twigs in a flat herringbone, thickly set with
    // short needles, and air between them.
    const twig = function* (x: number, y: number, angle: number, length: number, shade: number): Generator<void, void> {
      yield;
      const steps = Math.ceil(length * 190);
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        const droop = angle + 0.22 * t * t * Math.sign(Math.sin(angle));
        const px = x + Math.sin(droop) * length * t;
        const py = y + Math.cos(droop) * length * t;
        for (const side of [-1, 1]) {
          // Young shoots at the tips are lighter.
          const light = shade * (0.34 + 0.32 * t + 0.3 * random());
          leaf(px, py, droop + side * (0.45 + 0.5 * random()), 0.034 * (1.1 - 0.45 * t), 0.0042, light, 0.3 + 0.6 * t * random());
        }
      }
    };
    yield* twig(0.5, 0, 0, 0.97, 0.8);
    for (let i = 0; i < 19; i++) {
      const t = 0.05 + (0.88 * i) / 19;
      const side = i % 2 === 0 ? -1 : 1;
      const length = 0.44 * (1 - t) ** 0.8 * (0.62 + 0.5 * random());
      const angle = side * (0.92 + 0.16 * random());
      yield* twig(0.5, t, angle, length, 1);
      for (const k of [0.38, 0.66]) {
        if (length < 0.2) continue;
        const px = 0.5 + Math.sin(angle) * length * k;
        const py = t + Math.cos(angle) * length * k;
        yield* twig(px, py, angle - side * (0.7 + 0.2 * random()), length * 0.34, 0.95);
      }
    }
  } else if (foliage === 'tufts') {
    // Pine: long needles in brushes at the ends of bare twigs.
    const brush = function* (x: number, y: number, angle: number, length: number): Generator<void, void> {
      for (let i = 0; i < 150; i++) {
        if (i % 25 === 0) yield;
        const t = (i / 150) ** 0.8;
        const px = x + Math.sin(angle) * length * t;
        const py = y + Math.cos(angle) * length * t;
        const spread = (1.25 - 0.85 * t) * (random() * 2 - 1);
        const light = 0.3 + 0.35 * t + 0.32 * random();
        leaf(px, py, angle + spread, 0.13 * (0.75 + 0.4 * random()), 0.0042, light, random());
      }
    };
    const twigs = [[0.5, 0.1, 0, 0.6], [0.5, 0.18, -0.85, 0.4], [0.5, 0.26, 0.8, 0.4], [0.5, 0.45, -0.6, 0.34], [0.5, 0.52, 0.62, 0.3], [0.5, 0.05, -1.05, 0.42], [0.5, 0.08, 1.1, 0.4]] as const;
    leaf(0.5, 0, 0, 0.75, 0.007, 0.25, 0.9);
    for (const [x, y, angle, length] of twigs) {
      leaf(x, y, angle, length, 0.006, 0.25, 0.9);
      const at = 0.42;
      yield* brush(x + Math.sin(angle) * length * at, y + Math.cos(angle) * length * at, angle, length * 0.52);
    }
  } else {
    // A leafy shoot: a twig that forks a few times, leaves along every fork and
    // sky between them. Sprays any denser look like one huge leaf from afar.
    const broad = foliage === 'broad';
    const size = broad ? 0.074 : 0.052;
    const shoot = function* (x: number, y: number, angle: number, length: number, forks: number, shade: number): Generator<void, void> {
      yield;
      const curl = (random() - 0.5) * 0.9;
      const steps = Math.max(3, Math.round(length / (size * 0.62)));
      const stalk: [number, number, number][] = [];
      let [px, py, a] = [x, y, angle];
      for (let i = 0; i <= steps; i++) {
        stalk.push([px, py, a]);
        a += curl / steps;
        px += (Math.sin(a) * length) / steps;
        py += (Math.cos(a) * length) / steps;
      }
      // What lies underneath is painted first, and darker.
      for (let k = 0; k < forks; k++) {
        const t = 0.12 + (0.72 * (k + 0.5 * random())) / forks;
        const [sx, sy, sa] = stalk[Math.floor(t * steps)]!;
        const side = k % 2 === 0 ? -1 : 1;
        yield* shoot(sx, sy, sa + side * (0.6 + 0.45 * random()), length * (0.62 - 0.32 * t), forks > 5 ? 2 : 0, shade * (0.7 + 0.45 * random()));
      }
      for (const [i, [sx, sy, sa]] of stalk.entries()) {
        if (i === 0) continue;
        const [bx, by] = stalk[i - 1]!;
        leaf(bx, by, sa, (length / steps) * 1.15, 0.0045, 0.22, 0.95);
        for (const side of i === steps ? [0] : [-1, 1]) {
          if (random() < 0.3) continue;
          const long = size * (0.65 + 0.6 * random());
          leaf(sx, sy, sa + side * (0.7 + 0.7 * random()), long, long * (0.24 + 0.12 * random()), shade * (0.4 + 0.55 * random()), random());
        }
      }
    };
    yield* shoot(0.5, 0, 0, 0.85, broad ? 6 : 8, 1);
  }

  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = clamp(bright[i]!, 0, 1) * 255;
    data[i * 4 + 1] = hue[i]! * 255;
    data[i * 4 + 2] = tilt[i]! * 255;
    data[i * 4 + 3] = alpha[i]! * 255;
  }
  return { data, size };
}

/** With mipmaps made for alpha testing: plain ones would make far trees go bald. */
function cutout(data: Uint8Array, mipmaps: Mipmap[]): DataTexture {
  const texture = new DataTexture(data, SIZE, SIZE);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  texture.generateMipmaps = false;
  texture.mipmaps = mipmaps as never;
  texture.needsUpdate = true;
  return texture;
}

/** Replaces the picture of a leaf texture. */
export function setCutout(texture: DataTexture, data: Uint8Array): void {
  texture.image.data!.set(data);
  texture.mipmaps = atOnce(coverageMipmaps(data, SIZE)) as never;
  texture.needsUpdate = true;
}

interface Mipmap {
  data: Uint8Array;
  width: number;
  height: number;
}

export function* coverageMipmaps(data: Uint8Array, size: number): Generator<void, Mipmap[]> {
  const target = coverage(data, 1);
  const levels: Mipmap[] = [{ data, width: size, height: size }];
  let above = data;
  for (let side = size / 2; side >= 1; side /= 2) {
    const level = new Uint8Array(side * side * 4);
    for (let y = 0; y < side; y++) {
      if (y % 8 === 0) yield;
      for (let x = 0; x < side; x++) {
        for (let c = 0; c < 4; c++) {
          const at = (i: number, j: number) => above[((y * 2 + j) * side * 2 + x * 2 + i) * 4 + c]!;
          level[(y * side + x) * 4 + c] = (at(0, 0) + at(1, 0) + at(0, 1) + at(1, 1)) / 4;
        }
      }
    }
    above = level.slice();
    // Scale alpha until as much of this level passes the test as of the first.
    let lo = 0;
    let hi = 6;
    for (let i = 0; i < 12; i++) {
      yield;
      const scale = (lo + hi) / 2;
      if (coverage(level, scale) < target) lo = scale;
      else hi = scale;
    }
    for (let i = 3; i < level.length; i += 4) level[i] = Math.min(level[i]! * hi, 255);
    levels.push({ data: level, width: side, height: side });
  }
  return levels;
}

function coverage(data: Uint8Array, scale: number): number {
  let passing = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! * scale > 127) passing++;
  return passing / (data.length / 4);
}
