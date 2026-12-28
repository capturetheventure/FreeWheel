import type { Vector3 } from 'three/webgpu';
import type { Ground } from '../ground';
import { hash2 } from '../noise';
import type { PlantedTree } from '../plants/placement';

/** A place on the ground where something lives, with a random number to tell it apart. */
export interface Spot {
  x: number;
  y: number;
  z: number;
  seed: number;
}

/**
 * Spots around the rider, at most one per square of a grid. Which squares have
 * one depends on the place alone, so a rider meets the same ones every lap.
 */
export class Spots {
  private readonly found = new Map<string, Spot | null>();
  private cellX = NaN;
  private cellZ = NaN;

  constructor(
    private readonly size: number,
    private readonly reach: number,
    private readonly pick: (x: number, z: number, random: (salt: number) => number) => Spot | null,
  ) {}

  /** The spots within reach, or null while they are the same as last time. */
  around({ x, z }: Vector3): Spot[] | null {
    const cellX = Math.floor(x / this.size);
    const cellZ = Math.floor(z / this.size);
    if (cellX === this.cellX && cellZ === this.cellZ) return null;
    this.cellX = cellX;
    this.cellZ = cellZ;
    const n = Math.ceil(this.reach / this.size);
    const spots: Spot[] = [];
    const inReach = new Set<string>();
    for (let j = cellZ - n; j <= cellZ + n; j++) {
      for (let i = cellX - n; i <= cellX + n; i++) {
        const key = `${i},${j}`;
        inReach.add(key);
        let spot = this.found.get(key);
        if (spot === undefined) {
          const random = (salt: number) => hash2(i, j, 700 + salt);
          spot = this.pick((i + random(1)) * this.size, (j + random(2)) * this.size, random);
          this.found.set(key, spot);
        }
        if (spot) spots.push(spot);
      }
    }
    for (const key of this.found.keys()) if (!inReach.has(key)) this.found.delete(key);
    return spots;
  }
}

/** Under trees, where leaves come down. */
export function leafSpots(ground: Ground, avenues: readonly PlantedTree[]): Spots {
  return new Spots(5, 36, (x, z, random) => {
    if (random(3) > 0.55) return null;
    const under = ground.wood(x, z, ground.height(x, z), 1) > 0.5 || avenues.some((t) => Math.hypot(t.x - x, t.z - z) < 6);
    return under ? { x, y: ground.height(x, z), z, seed: random(4) } : null;
  });
}

/** Over open grass near the road, where insects fly. */
export function meadowSpots(ground: Ground): Spots {
  return new Spots(9, 38, (x, z, random) => {
    if (random(3) > 0.4) return null;
    const road = ground.roadDistance(x, z);
    if (road < 5 || road > 24 || ground.wood(x, z, ground.height(x, z), 1) > 0.4) return null;
    return { x, y: ground.height(x, z), z, seed: random(4) };
  });
}
