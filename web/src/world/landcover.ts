import { fbm, hash2, smoothstep } from './noise';

/**
 * What the land is used for: woods, farmland, open grass. The terrain colours
 * itself by this and the trees are planted by it, so the two always agree.
 */

/** Side of the table of random numbers behind the fields; the shader has a copy. */
export const FIELD_TABLE = 64;
/** The fields' rows run at this angle to the grid of the map. */
export const FIELD_ANGLE = 0.42;
export const FIELD_DEPTH = 135;
/** A row's fields are between this and twice this wide. */
export const FIELD_WIDTH = 95;

/** RGBA8. Per row: r = field width, g = offset. Per field (row, column): b = crop, a = shade. */
export const fieldTable = createFieldTable();

function createFieldTable(): Uint8Array {
  const data = new Uint8Array(FIELD_TABLE * FIELD_TABLE * 4);
  for (let row = 0; row < FIELD_TABLE; row++) {
    for (let column = 0; column < FIELD_TABLE; column++) {
      const at = (row * FIELD_TABLE + column) * 4;
      data[at] = hash2(row, 0, 101) * 256;
      data[at + 1] = hash2(row, 0, 102) * 256;
      data[at + 2] = hash2(column, row, 103) * 256;
      data[at + 3] = hash2(column, row, 104) * 256;
    }
  }
  return data;
}

const COS = Math.cos(FIELD_ANGLE);
const SIN = Math.sin(FIELD_ANGLE);

/** What a field grows. The shader draws the same limits, see `fieldColor`. */
export type Crop = 'pasture' | 'hay' | 'wheat' | 'green' | 'soil';

export function cropAt(x: number, z: number): Crop {
  const u = x * COS + z * SIN;
  const v = -x * SIN + z * COS;
  const row = wrap(Math.floor(v / FIELD_DEPTH));
  const first = row * FIELD_TABLE * 4;
  const width = FIELD_WIDTH * (1 + fieldTable[first]! / 255);
  const column = wrap(Math.floor(u / width + (fieldTable[first + 1]! / 255) * 8));
  const crop = fieldTable[(row * FIELD_TABLE + column) * 4 + 2]! / 255;
  if (crop <= 0.34) return 'pasture';
  if (crop <= 0.55) return 'hay';
  if (crop <= 0.76) return 'wheat';
  return crop <= 0.92 ? 'green' : 'soil';
}

/** Distance to the nearest field boundary. */
export function fieldEdge(x: number, z: number): number {
  const u = x * COS + z * SIN;
  const v = -x * SIN + z * COS;
  const row = Math.floor(v / FIELD_DEPTH);
  const at = wrap(row) * FIELD_TABLE * 4;
  const width = FIELD_WIDTH * (1 + fieldTable[at]! / 255);
  const along = u / width + (fieldTable[at + 1]! / 255) * 8;
  const across = v / FIELD_DEPTH - row;
  const column = along - Math.floor(along);
  return Math.min(
    Math.min(column, 1 - column) * width,
    Math.min(across, 1 - across) * FIELD_DEPTH,
  );
}

function wrap(i: number): number {
  return ((i % FIELD_TABLE) + FIELD_TABLE) % FIELD_TABLE;
}

/** How wooded a place is, 0 (open) to 1 (closed forest). `flatness` is the normal's y. */
export function woodland(x: number, z: number, flatness: number): number {
  // Broad forests, with glades and an irregular edge. Slopes too steep to
  // farm are left to the trees.
  const broad = fbm(x / 620 + 11.3, z / 620 - 4.1, 2);
  const detail = fbm(x / 110 - 7.7, z / 110 + 2.9, 2);
  const steep = smoothstep(0.985, 0.88, flatness);
  return smoothstep(0.04, 0.16, broad + detail * 0.32 + steep * 0.22 - 0.03);
}

/** How much a place is farmland, 0 to 1: gentle, open, and in farming country. */
export function farmland(x: number, z: number, flatness: number, wood: number): number {
  const country = fbm(x / 1500 - 3.3, z / 1500 + 8.8, 2);
  return (
    smoothstep(-0.12, -0.02, country) *
    smoothstep(0.955, 0.985, flatness) *
    smoothstep(0.12, 0.02, wood)
  );
}
