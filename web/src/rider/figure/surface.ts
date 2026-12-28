import type { Box3 } from 'three/webgpu';
import { atOnce } from '../../world/slices';
import { near, solidDistance, type Solid } from './solid';

export interface SurfaceMesh {
  positions: number[];
  normals: number[];
  indices: number[];
}

const BLOCK = 4;
const SIDE = BLOCK + 1;
const CORNERS = [0, 1, SIDE, SIDE + 1, SIDE * SIDE, SIDE * SIDE + 1, SIDE * SIDE + SIDE, SIDE * SIDE + SIDE + 1];
const EDGES: [number, number][] = [
  [0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7],
];
const KEY = 2048;

/**
 * The skin of a solid as an even triangle mesh ("surface nets"): one vertex in
 * every cell the surface passes through, then moved exactly on to it. Normals
 * come from the solid, so they are smooth however large the cells.
 */
export function meshSolid(solid: Solid, bounds: Box3, cell: number): SurfaceMesh {
  return atOnce(meshingSolid(solid, bounds, cell));
}

/** The same, as work that can be interrupted. */
export function* meshingSolid(solid: Solid, bounds: Box3, cell: number): Generator<void, SurfaceMesh> {
  const { min, max } = bounds;
  const positions: number[] = [];
  const sources: Solid[] = [];
  const vertexOf = new Map<number, number>();
  const crossings: number[] = []; // cell key, axis, 1 if the solid is on the low side
  const values = new Float64Array(SIDE * SIDE * SIDE);
  const size = BLOCK * cell;
  const radius = (size * Math.sqrt(3)) / 2;
  const blocks = [max.x - min.x, max.y - min.y, max.z - min.z].map((d) => Math.ceil(d / size));

  for (let bz = 0; bz < blocks[2]!; bz++) {
    for (let by = 0; by < blocks[1]!; by++) {
      for (let bx = 0; bx < blocks[0]!; bx++) {
        const ox = min.x + bx * size;
        const oy = min.y + by * size;
        const oz = min.z + bz * size;
        const cx = ox + size / 2;
        const cy = oy + size / 2;
        const cz = oz + size / 2;
        // Distances may be off by a little; look a bit farther than the block.
        const middle = solidDistance(solid, cx, cy, cz);
        if (Math.abs(middle) > radius * 1.35 + 0.01) continue;
        yield;
        const local = near(solid, cx, cy, cz, radius);

        let some = false;
        let all = true;
        for (let k = 0, n = 0; k < SIDE; k++) {
          for (let j = 0; j < SIDE; j++) {
            for (let i = 0; i < SIDE; i++, n++) {
              const d = solidDistance(local, ox + i * cell, oy + j * cell, oz + k * cell);
              values[n] = d;
              if (d < 0) some = true;
              else all = false;
            }
          }
        }
        if (!some || all) continue;

        for (let k = 0; k < BLOCK; k++) {
          for (let j = 0; j < BLOCK; j++) {
            for (let i = 0; i < BLOCK; i++) {
              const n = i + SIDE * (j + SIDE * k);
              const key = bx * BLOCK + i + 1 + KEY * (by * BLOCK + j + 1 + KEY * (bz * BLOCK + k + 1));
              const inside = values[n]! < 0;
              for (let axis = 0; axis < 3; axis++) {
                const step = axis === 0 ? 1 : axis === 1 ? SIDE : SIDE * SIDE;
                if (values[n + step]! < 0 !== inside) crossings.push(key, axis, inside ? 1 : 0);
              }
              let count = 0;
              let x = 0;
              let y = 0;
              let z = 0;
              for (const [a, b] of EDGES) {
                const va = values[n + CORNERS[a]!]!;
                const vb = values[n + CORNERS[b]!]!;
                if (va < 0 === vb < 0) continue;
                const t = va / (va - vb);
                x += (a & 1) + t * ((b & 1) - (a & 1));
                y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
                z += (a >> 2) + t * ((b >> 2) - (a >> 2));
                count++;
              }
              if (count === 0) continue;
              vertexOf.set(key, positions.length / 3);
              positions.push(
                ox + (i + x / count) * cell,
                oy + (j + y / count) * cell,
                oz + (k + z / count) * cell,
              );
              sources.push(local);
            }
          }
        }
      }
    }
  }

  yield;
  const indices: number[] = [];
  const strides = [1, KEY, KEY * KEY];
  for (let c = 0; c < crossings.length; c += 3) {
    const key = crossings[c]!;
    const axis = crossings[c + 1]!;
    const u = strides[(axis + 1) % 3]!;
    const w = strides[(axis + 2) % 3]!;
    // The four cells round this edge, counterclockwise about the axis.
    const p = vertexOf.get(key);
    const q = vertexOf.get(key - u);
    const r = vertexOf.get(key - u - w);
    const s = vertexOf.get(key - w);
    if (p === undefined || q === undefined || r === undefined || s === undefined) continue;
    if (crossings[c + 2]) indices.push(p, q, r, p, r, s);
    else indices.push(p, r, q, p, s, r);
  }

  // Pull each vertex on to the surface, and take the slope there as its normal.
  const normals: number[] = [];
  const h = cell * 0.15;
  for (let i = 0; i < sources.length; i++) {
    if (i % 128 === 0) yield;
    const source = sources[i]!;
    let x = positions[i * 3]!;
    let y = positions[i * 3 + 1]!;
    let z = positions[i * 3 + 2]!;
    // One step along the slope, measured on one side only, brings it there.
    const here = solidDistance(source, x, y, z);
    let nx = solidDistance(source, x + h, y, z) - here;
    let ny = solidDistance(source, x, y + h, z) - here;
    let nz = solidDistance(source, x, y, z + h) - here;
    let length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    const move = Math.max(Math.min(here / Math.max(length / h, 0.5), cell / 2), -cell / 2) / length;
    x -= nx * move;
    y -= ny * move;
    z -= nz * move;
    // The normal comes from four points round it, which is as good as six.
    const a = solidDistance(source, x + h, y - h, z - h);
    const b = solidDistance(source, x - h, y - h, z + h);
    const c = solidDistance(source, x - h, y + h, z - h);
    const d = solidDistance(source, x + h, y + h, z + h);
    nx = a - b - c + d;
    ny = -a - b + c + d;
    nz = -a + b - c + d;
    length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    normals.push(nx / length, ny / length, nz / length);
  }
  return { positions, normals, indices };
}
