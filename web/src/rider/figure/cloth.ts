import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';
import { atOnce, inSlices, slices } from '../../world/slices';

/**
 * Two small repeating patterns that make a surface read as cloth, drawn in
 * code once and shared by every rider: folds as they lie when cloth gathers,
 * and the dimples of a sports knit.
 *
 * Red and green hold the slope across and along (0.5 is level, the ends are
 * `STEEPEST`), blue the height, and alpha even clouds without a direction. Slopes average out in the smaller mip levels,
 * so both patterns fade with distance instead of shimmering.
 */

/** Metres that one repeat of a pattern covers. */
export const FOLD_TILE = 0.5;
export const KNIT_TILE = 0.0112;
/** From the bottom of a full fold to its top, in metres. */
export const FOLD_HEIGHT = 0.0055;
/** The slope that the largest and smallest byte stand for. */
export const STEEPEST = 1.5;

const FOLD_SIZE = 256;
const KNIT_SIZE = 64;
const KNIT_CELLS = 4;
const KNIT_DEPTH = 0.0005;

type Work<T> = Generator<void, T>;

/** Repeatable random numbers from 0 to 1. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

let folds: Float32Array | undefined;

/**
 * Heights from 0 to 1. Folds run mostly across (along u), taper off at both
 * ends, bend a little and run into one another, leaving sharp valleys between
 * round backs.
 */
function* foldingHeights(): Work<Float32Array> {
  if (folds) return folds;
  const size = FOLD_SIZE;
  const heights = new Float32Array(size * size);
  const next = random(11);
  const texel = FOLD_TILE / size;
  for (let i = 0; i < 78; i++) {
    yield;
    const long = i < 40;
    const half = long ? 0.06 + 0.08 * next() : 0.02 + 0.03 * next();
    const width = long ? 0.0095 + 0.011 * next() : 0.005 + 0.005 * next();
    const height = long ? 0.55 + 0.45 * next() : 0.2 + 0.3 * next();
    const angle = (next() - 0.5) * 1.1;
    const bend = (next() - 0.5) * 5;
    const cx = next() * size;
    const cy = next() * size;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const reachX = Math.ceil((half * Math.abs(c) + 0.03) / texel);
    const reachY = Math.ceil((half * Math.abs(s) + half * half * 2.5 + width) / texel);
    for (let y = -reachY; y <= reachY; y++) {
      for (let x = -reachX; x <= reachX; x++) {
        const t = (x * c + y * s) * texel;
        const along = 1 - (t / half) ** 2;
        if (along <= 0) continue;
        const off = ((y * c - x * s) * texel - bend * t * t) / (width * (0.55 + 0.45 * along));
        const across = 1 - off * off;
        if (across <= 0) continue;
        const h = height * along * across * (2 - across);
        const at = ((Math.floor(cy) + y) & (size - 1)) * size + ((Math.floor(cx) + x) & (size - 1));
        const other = heights[at]!;
        // The higher one shows, and lifts a little where they cross.
        heights[at] = Math.max(h, other) + 0.12 * Math.min(h, other);
      }
    }
  }
  for (let i = 0; i < heights.length; i++) heights[i] = Math.min(heights[i]!, 1);
  return (folds = heights);
}

/** Height of the folds at a place on the cloth, 0 to 1, for shaping the mesh. */
export function foldAt(u: number, v: number): number {
  const heights = folds ?? atOnce(foldingHeights());
  const x = (u / FOLD_TILE) * FOLD_SIZE - 0.5;
  const y = (v / FOLD_TILE) * FOLD_SIZE - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const at = (i: number, k: number) =>
    heights[((y0 + k) & (FOLD_SIZE - 1)) * FOLD_SIZE + ((x0 + i) & (FOLD_SIZE - 1))]!;
  const low = at(0, 0) + (at(1, 0) - at(0, 0)) * (x - x0);
  const high = at(0, 1) + (at(1, 1) - at(0, 1)) * (x - x0);
  return low + (high - low) * (y - y0);
}

/** Dimples in staggered rows, 0 to 1. */
function knitHeights(): Float32Array {
  const size = KNIT_SIZE;
  const heights = new Float32Array(size * size);
  const cell = size / KNIT_CELLS;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = Math.floor(y / cell);
      const dx = ((x + 0.5 + (row % 2) * cell * 0.5) % cell) / cell - 0.5;
      const dy = ((y + 0.5) % cell) / cell - 0.5;
      heights[y * size + x] = 1 - Math.exp(-(dx * dx * 1.3 + dy * dy) * 16);
    }
  }
  return heights;
}

/** Soft blotches at three sizes, 0 to 1. */
function* cloudHeights(size: number): Work<Float32Array> {
  const next = random(5);
  const out = new Float32Array(size * size);
  for (const [cells, weight] of [[8, 0.45], [20, 0.33], [52, 0.22]] as const) {
    const grid = Float32Array.from({ length: cells * cells }, next);
    for (let y = 0; y < size; y++) {
      if (y % 16 === 0) yield;
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells;
        const gy = (y / size) * cells;
        const ix = Math.floor(gx);
        const iy = Math.floor(gy);
        const fx = (gx - ix) ** 2 * (3 - 2 * (gx - ix));
        const fy = (gy - iy) ** 2 * (3 - 2 * (gy - iy));
        const at = (i: number, k: number) => grid[((iy + k) % cells) * cells + ((ix + i) % cells)]!;
        const low = at(0, 0) + (at(1, 0) - at(0, 0)) * fx;
        const high = at(0, 1) + (at(1, 1) - at(0, 1)) * fx;
        out[y * size + x]! += weight * (low + (high - low) * fy);
      }
    }
  }
  return out;
}

function* pattern(heights: Float32Array, size: number, tile: number, height: number): Work<DataTexture> {
  const data = new Uint8Array(size * size * 4);
  const clouds = yield* cloudHeights(size);
  const step = (2 * tile) / size;
  const byte = (slope: number) =>
    Math.round((Math.min(Math.max(slope / STEEPEST, -1), 1) * 0.5 + 0.5) * 254);
  const at = (x: number, y: number) => heights[(y & (size - 1)) * size + (x & (size - 1))]! * height;
  for (let y = 0, i = 0; y < size; y++) {
    if (y % 16 === 0) yield;
    for (let x = 0; x < size; x++, i += 4) {
      data[i] = byte((at(x + 1, y) - at(x - 1, y)) / step);
      data[i + 1] = byte((at(x, y + 1) - at(x, y - 1)) / step);
      data[i + 2] = Math.round(heights[y * size + x]! * 255);
      data[i + 3] = Math.round(clouds[y * size + x]! * 255);
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

interface ClothTextures { folds: DataTexture; knit: DataTexture }
let textures: ClothTextures | undefined;

function* weavingCloth(): Work<ClothTextures> {
  const folds = yield* pattern(yield* foldingHeights(), FOLD_SIZE, FOLD_TILE, FOLD_HEIGHT);
  const knit = yield* pattern(knitHeights(), KNIT_SIZE, KNIT_TILE, KNIT_DEPTH);
  return (textures ??= { folds, knit });
}

/** Made with the first rider and kept: together about 360 kB. */
export const clothTextures = (): ClothTextures => textures ?? atOnce(weavingCloth());

let weaving: Promise<ClothTextures> | undefined;
/** Makes them beforehand without holding up the page. */
export const clothReady = (): Promise<unknown> => (weaving ??= inSlices(weavingCloth(), slices()));
