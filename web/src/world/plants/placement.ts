import { CLEAR } from '../dimensions';
import type { Ground } from '../ground';
import { hash2 } from '../noise';
import type { SurfacePoint } from '../terrain';
import { IN_THE_WAY, isLow } from './species';

/**
 * Where trees and bushes grow. Pure functions of the place, so the same route
 * always gets the same trees, in whatever order its cells are visited. What
 * grows at a spot is up to the biome.
 */
export const CELL = 128;

export interface Plant {
  x: number;
  y: number;
  z: number;
  scale: number;
  /** Height relative to width. */
  stretch: number;
  yaw: number;
  /** 0 to 1, for telling neighbours apart by colour. */
  tone: number;
  species: number;
}

/** Things plants have to keep clear of, apart from the road. */
export interface Obstacles {
  /** Whether a circle touches a building, yard or anything else built. */
  blocked(x: number, z: number, radius: number): boolean;
  /** Whether a plant that reaches so far would stand where animals feed and hop. Grass may grow there. */
  onPad?(x: number, z: number, reach: number): boolean;
}

/** A tree somebody planted, rather than one that grew. */
export interface PlantedTree {
  x: number;
  z: number;
  species: number;
}

/** Steepest slope trees grow on, as the vertical part of the normal: about 45 degrees. */
export const MIN_FLATNESS = 0.7;

/**
 * Distance between planting spots. Woods far from the road are always seen
 * from afar: fewer, larger trees fill them. This depends on the distance to
 * the road, not to the rider, so no tree ever appears or vanishes nearby.
 */
const ZONES = [
  { margin: 130, spacing: 7.2, scale: 1 },
  { margin: 520, spacing: 11.5, scale: 1.18 },
  { margin: Infinity, spacing: 19, scale: 1.55 },
] as const;

export function plantCell(
  ground: Ground,
  obstacles: Obstacles,
  /** Returns false where the ground isn't there yet; then so does this. */
  surface: (x: number, z: number, out: SurfacePoint) => boolean,
  cellX: number,
  cellZ: number,
  /** Trees of an avenue; may lie outside the cell. */
  planted: readonly PlantedTree[] = [],
): Plant[] | null {
  const minX = cellX * CELL;
  const minZ = cellZ * CELL;
  const zone = ZONES.findIndex(
    ({ margin }) => margin === Infinity || ground.roadNear(minX, minZ, CELL, margin),
  ) as 0 | 1 | 2;
  const { scale: zoneScale } = ZONES[zone]!;
  const spacing = ground.biome.flora.spacing?.[zone] ?? ZONES[zone]!.spacing;
  const plants: Plant[] = [];
  const point: SurfacePoint = { y: 0, flatness: 1 };

  // Spots belong to one endless grid; the cell takes those that lie in it.
  const from = (min: number) => Math.floor(min / spacing);
  for (let j = from(minZ); j * spacing < minZ + CELL; j++) {
    for (let i = from(minX); i * spacing < minX + CELL; i++) {
      const random = (salt: number) => hash2(i, j, salt * 8 + zone);
      const x = (i + 0.5 + (random(1) - 0.5) * 0.85) * spacing;
      const z = (j + 0.5 + (random(2) - 0.5) * 0.85) * spacing;
      if (x < minX || x >= minX + CELL || z < minZ || z >= minZ + CELL) continue;
      if (!surface(x, z, point)) return null;
      if (point.flatness < MIN_FLATNESS) continue;

      const wood = ground.wood(x, z, point.y, point.flatness);
      const farmed = ground.farm(x, z, point.flatness, wood);
      const choice = ground.biome.flora.plant({
        x, y: point.y, z, flatness: point.flatness, wood, farmed, zone, spacing, ground, random,
      });
      if (!choice) continue;
      const { species, size } = choice;
      const bush = isLow(species);
      const clearance = bush ? CLEAR.bush : CLEAR.tree;
      if (ground.roadDistance(x, z) < clearance + random(6) * (bush ? 1 : 2.5)) continue;
      if (obstacles.blocked(x, z, bush ? 1.5 : 4)) continue;

      const scale = (0.72 + 0.5 * random(7)) * size * zoneScale;
      if (obstacles.onPad?.(x, z, (IN_THE_WAY[species] ?? Infinity) * scale)) continue;
      plants.push({
        x,
        z,
        // Trunks reach 0.6 m into the ground, more than a slope takes away.
        y: point.y - 0.1,
        scale,
        stretch: (0.88 + 0.26 * random(8)) / Math.sqrt(zoneScale),
        yaw: random(9) * Math.PI * 2,
        tone: random(10),
        species,
      });
    }
  }

  for (const { x, z, species } of planted) {
    if (x < minX || x >= minX + CELL || z < minZ || z >= minZ + CELL) continue;
    if (!surface(x, z, point)) return null;
    const random = (salt: number) => hash2(Math.round(x * 10), Math.round(z * 10), salt);
    plants.push({
      x,
      z,
      y: point.y - 0.1,
      scale: 0.78 + 0.16 * random(1),
      stretch: 0.98 + 0.12 * random(2),
      yaw: random(3) * Math.PI * 2,
      tone: random(4),
      species,
    });
  }
  return plants;
}
