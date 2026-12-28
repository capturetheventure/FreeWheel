import { FINE_CELL } from './dimensions';
import type { Ground } from './ground';

/** Cells along a tile's side. The same for all sizes: larger tiles are coarser. */
export const TILE_CELLS = 32;
export const ROOT_SIZE = 2048;
const FINE_SIZE = TILE_CELLS * FINE_CELL;
/** Smallest tiles of a square that is still far from the rider. */
export const DISTANT_SIZE = FINE_SIZE * 4;

export interface Tile {
  x: number;
  z: number;
  size: number;
}

/**
 * Splits a root square into tiles: 2 m cells along the road, coarser away from
 * it. Detail depends on the distance to the road, not to the camera, so tiles
 * near the rider never change and nothing pops. Squares kilometres away stop
 * at `smallest`. Some land needs more detail than most, see `Land.detail`.
 */
export function tilesFor(
  ground: Ground,
  x: number,
  z: number,
  smallest = FINE_SIZE,
  size = ROOT_SIZE,
): Tile[] {
  const margin = Math.max(20 + size * 0.25, ground.land.detail[size] ?? 0);
  if (size <= smallest || !(ground.roadNear(x, z, size, margin) || ground.land.detailed?.(x, z, size))) {
    return [{ x, z, size }];
  }
  const half = size / 2;
  return [
    ...tilesFor(ground, x, z, smallest, half),
    ...tilesFor(ground, x + half, z, smallest, half),
    ...tilesFor(ground, x, z + half, smallest, half),
    ...tilesFor(ground, x + half, z + half, smallest, half),
  ];
}
