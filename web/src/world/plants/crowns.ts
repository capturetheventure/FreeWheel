import type { Vector3 } from 'three/webgpu';

/** A plant as a camera meets it: an upright cylinder around its foliage. The trunk doesn't count. */
export interface Crown {
  x: number;
  z: number;
  /** Heights of its lowest foliage and its tip, above sea level. */
  bottom: number;
  top: number;
  radius: number;
}

/**
 * How much of the way from one point to another is free of plants, as a share
 * of it. Those that the way begins in don't count: they hang over the road.
 */
export function freeShare(from: Vector3, to: Vector3, crowns: Iterable<Crown>, margin: number): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const a = dx * dx + dz * dz;
  let free = 1;
  if (a < 1e-6) return free;
  for (const { x, z, bottom, top, radius } of crowns) {
    const ox = from.x - x;
    const oz = from.z - z;
    const reach = radius + margin;
    const c = ox * ox + oz * oz - reach * reach;
    if (c <= 0) continue;
    const b = ox * dx + oz * dz;
    const d = b * b - a * c;
    if (b >= 0 || d <= 0) continue;
    let enters = (-b - Math.sqrt(d)) / a;
    let leaves = (-b + Math.sqrt(d)) / a;
    // Of that part, the one between the plant's lower and upper end.
    const dy = to.y - from.y;
    if (Math.abs(dy) < 1e-6) {
      if (from.y < bottom || from.y > top) continue;
    } else {
      const [one, other] = [(bottom - from.y) / dy, (top - from.y) / dy];
      enters = Math.max(enters, Math.min(one, other));
      leaves = Math.min(leaves, Math.max(one, other));
    }
    if (enters < leaves) free = Math.min(free, enters);
  }
  return free;
}
