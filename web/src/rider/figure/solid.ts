import type { Vector3 } from 'three/webgpu';

/**
 * Soft solids as signed distance functions: negative inside, in metres. A body
 * is many simple ones melted together, which is what makes shoulders and hips
 * run into limbs without a seam.
 */
export interface Primitive {
  distance(x: number, y: number, z: number): number;
}

/** A capsule with a different radius at each end. */
export function cone(a: Vector3, b: Vector3, r0: number, r1: number): Primitive {
  const bx = b.x - a.x;
  const by = b.y - a.y;
  const bz = b.z - a.z;
  const l2 = bx * bx + by * by + bz * bz;
  const rr = r0 - r1;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const { x: ax, y: ay, z: az } = a;
  return {
    distance(x, y, z) {
      const px = x - ax;
      const py = y - ay;
      const pz = z - az;
      const t = px * bx + py * by + pz * bz;
      const w = t - l2;
      const qx = px * l2 - bx * t;
      const qy = py * l2 - by * t;
      const qz = pz * l2 - bz * t;
      const x2 = qx * qx + qy * qy + qz * qz;
      const y2 = t * t * l2;
      const z2 = w * w * l2;
      const k = Math.sign(rr) * rr * rr * x2;
      if (Math.sign(w) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r1;
      if (Math.sign(t) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r0;
      return (Math.sqrt(x2 * a2 * il2) + t * rr) * il2 - r0;
    },
  };
}

/** An ellipsoid with its axes along three orthogonal unit vectors. */
export function ellipsoid(
  centre: Vector3,
  axes: [Vector3, Vector3, Vector3],
  radii: [number, number, number],
): Primitive {
  const [u, v, w] = axes;
  const [a, b, c] = radii;
  const smallest = Math.min(a, b, c);
  return {
    distance(x, y, z) {
      const px = x - centre.x;
      const py = y - centre.y;
      const pz = z - centre.z;
      const e = (px * u.x + py * u.y + pz * u.z) / a;
      const f = (px * v.x + py * v.y + pz * v.z) / b;
      const g = (px * w.x + py * w.y + pz * w.z) / c;
      const k0 = Math.sqrt(e * e + f * f + g * g);
      if (k0 < 1e-6) return -smallest;
      const ea = e / a;
      const fb = f / b;
      const gc = g / c;
      return (k0 * (k0 - 1)) / Math.sqrt(ea * ea + fb * fb + gc * gc);
    },
  };
}

/** The smaller of two distances, with the crease between them filled over about `k`. */
export function blend(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Primitives melted together over `softness`, then into the groups before over `join`. */
export interface Group {
  name: string;
  softness: number;
  join: number;
  parts: { primitive: Primitive; bone: number }[];
}

/**
 * A solid made of groups, plus a finishing `shape` step that may cut or
 * emboss the distance.
 */
export interface Solid {
  groups: Group[];
  shape?: (distance: number, x: number, y: number, z: number) => number;
}

export function solidDistance(solid: Solid, x: number, y: number, z: number): number {
  let total = Infinity;
  const { groups } = solid;
  // Called hundreds of thousands of times for one body, hence plain loops.
  for (let g = 0; g < groups.length; g++) {
    const { softness, join, parts } = groups[g]!;
    if (parts.length === 0) continue;
    let d = parts[0]!.primitive.distance(x, y, z);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i]!.primitive.distance(x, y, z);
      const gap = softness - Math.abs(d - part);
      d = d < part ? d : part;
      if (gap > 0) d -= (gap * gap * 0.25) / softness;
    }
    total = total === Infinity ? d : blend(total, d, join);
  }
  return solid.shape ? solid.shape(total, x, y, z) : total;
}

/** The same solid with only the parts that matter within `radius` of a point. */
export function near(solid: Solid, x: number, y: number, z: number, radius: number): Solid {
  const distances = solid.groups.map((group) =>
    group.parts.map((part) => part.primitive.distance(x, y, z)),
  );
  const closest = Math.min(...distances.flat());
  const groups = solid.groups
    .map((group, g) => {
      const limit = closest + (2 * radius + Math.max(group.softness, group.join)) * 1.4;
      return { ...group, parts: group.parts.filter((_, i) => distances[g]![i]! < limit) };
    })
    .filter((group) => group.parts.length > 0);
  return { ...solid, groups };
}
