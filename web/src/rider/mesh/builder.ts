import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
  Uint8BufferAttribute,
  Vector3,
} from 'three/webgpu';

/** Which kit colour tints a surface. 0 leaves its own colour alone. */
export type Paint = 0 | 1 | 2 | 3;

export interface Surface {
  /** sRGB, 0xrrggbb. Multiplied by the kit colour when `paint` is set. */
  color: number;
  roughness: number;
  metalness?: number;
  paint?: Paint;
}

/** Triangles of one part, before it is given a surface and a bone. */
export interface Shape {
  positions: number[];
  normals: number[];
  indices: number[];
}

/**
 * Collects rigid parts into one skinned geometry, so that a whole bike is a
 * single draw call. Attributes: position, normal, skinIndex, skinWeight,
 * `tint` (linear rgb, paint) and `finish` (roughness, metalness, and how open to
 * the sky it is, from 0 to 1).
 */
export class PartBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly tints: number[] = [];
  private readonly finishes: number[] = [];
  private readonly bones: number[] = [];
  private readonly indices: number[] = [];

  add(shape: Shape, bone: number, surface: Surface): this {
    const base = this.positions.length / 3;
    const [r, g, b] = linear(surface.color);
    for (const v of shape.positions) this.positions.push(v);
    for (const v of shape.normals) this.normals.push(v);
    for (const i of shape.indices) this.indices.push(base + i);
    for (let i = 0; i < shape.positions.length / 3; i++) {
      this.tints.push(r, g, b, surface.paint ?? 0);
      this.finishes.push(surface.roughness, surface.metalness ?? 0);
      this.bones.push(bone);
    }
    return this;
  }

  /** `open` says how much of the sky a point sees. */
  build(open: (x: number, y: number, z: number, bone: number) => number = () => 1): BufferGeometry {
    const count = this.bones.length;
    const skinIndex = new Uint8Array(count * 4);
    const skinWeight = new Uint8Array(count * 4);
    this.bones.forEach((bone, i) => {
      skinIndex[i * 4] = bone;
      skinWeight[i * 4] = 255;
    });
    const geometry = new BufferGeometry();
    const floats = (name: string, data: number[], size: number) =>
      geometry.setAttribute(name, new BufferAttribute(new Float32Array(data), size));
    floats('position', this.positions, 3);
    floats('normal', this.normals, 3);
    floats('tint', this.tints, 4);
    const finish = this.bones.flatMap((bone, i) => [
      this.finishes[i * 2]!, this.finishes[i * 2 + 1]!,
      open(this.positions[i * 3]!, this.positions[i * 3 + 1]!, this.positions[i * 3 + 2]!, bone),
    ]);
    floats('finish', finish, 3);
    geometry.setAttribute('skinIndex', new Uint8BufferAttribute(skinIndex, 4));
    geometry.setAttribute('skinWeight', new Uint8BufferAttribute(skinWeight, 4, true));
    geometry.setIndex(indexAttribute(this.indices, count));
    return geometry;
  }
}

export function indexAttribute(indices: number[], vertexCount: number): BufferAttribute {
  return vertexCount < 65536
    ? new Uint16BufferAttribute(indices, 1)
    : new Uint32BufferAttribute(indices, 1);
}

export function linear(hex: number): [number, number, number] {
  const channel = (shift: number) => {
    const c = ((hex >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(16), channel(8), channel(0)];
}

export function transform(shape: Shape, matrix: Matrix4): Shape {
  const v = new Vector3();
  const positions: number[] = [];
  const normals: number[] = [];
  for (let i = 0; i < shape.positions.length; i += 3) {
    v.fromArray(shape.positions, i).applyMatrix4(matrix);
    positions.push(v.x, v.y, v.z);
    v.fromArray(shape.normals, i).transformDirection(matrix);
    normals.push(v.x, v.y, v.z);
  }
  return { positions, normals, indices: shape.indices };
}

export function at(shape: Shape, x: number, y: number, z: number): Shape {
  return transform(shape, new Matrix4().makeTranslation(x, y, z));
}

/** The same part on the other side of the bike. */
export function mirror(shape: Shape): Shape {
  const flip = (values: number[]) => values.map((v, i) => (i % 3 === 0 ? -v : v));
  const indices: number[] = [];
  for (let i = 0; i < shape.indices.length; i += 3) {
    indices.push(shape.indices[i]!, shape.indices[i + 2]!, shape.indices[i + 1]!);
  }
  return { positions: flip(shape.positions), normals: flip(shape.normals), indices };
}

export interface SweepOptions {
  /** Points around the section. */
  around?: number;
  /** Joins the last station to the first and leaves out the caps. */
  closed?: boolean;
  /** Section shape: 2 is an ellipse, higher is squarer. */
  square?: number;
  /** Direction the section's first radius is measured along, at the start. */
  side?: Vector3;
}

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);

/**
 * A tube along a line of points. `radius(t)` gives the section's two half
 * widths at `t` from 0 to 1: across (along `side`, by default the bike's x)
 * and at right angles to that.
 */
export function sweep(
  points: Vector3[],
  radius: (t: number) => [number, number],
  { around = 12, closed = false, square = 2, side }: SweepOptions = {},
): Shape {
  const n = points.length;
  const shape: Shape = { positions: [], normals: [], indices: [] };
  const lengths = [0];
  for (let i = 1; i < n; i++) lengths.push(lengths[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
  const total = lengths[n - 1]!;
  const tangent = new Vector3();
  const u = new Vector3();
  const v = new Vector3();
  const normal = new Vector3();
  const reference = side?.clone();
  const tangentAt = (i: number) => {
    const next = closed ? points[(i + 1) % n]! : points[Math.min(i + 1, n - 1)]!;
    const last = closed ? points[(i - 1 + n) % n]! : points[Math.max(i - 1, 0)]!;
    return tangent.subVectors(next, last).normalize();
  };
  const ring = (i: number, cap: number) => {
    const [ru, rv] = radius(total > 0 ? lengths[i]! / total : 0);
    const first = shape.positions.length / 3;
    for (let k = 0; k < around; k++) {
      const a = (k / around) * 2 * Math.PI;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const pu = Math.sign(c) * Math.abs(c) ** (2 / square) * ru;
      const pv = Math.sign(s) * Math.abs(s) ** (2 / square) * rv;
      shape.positions.push(
        points[i]!.x + u.x * pu + v.x * pv,
        points[i]!.y + u.y * pu + v.y * pv,
        points[i]!.z + u.z * pu + v.z * pv,
      );
      if (cap !== 0) normal.copy(tangent).multiplyScalar(cap);
      else {
        const e = 2 - 2 / square;
        const nu = (Math.sign(c) * Math.abs(c) ** e) / Math.max(ru, 1e-6);
        const nv = (Math.sign(s) * Math.abs(s) ** e) / Math.max(rv, 1e-6);
        normal.copy(u).multiplyScalar(nu).addScaledVector(v, nv).normalize();
        // Where the tube flares, its surface faces back along it.
        const h = 0.01;
        const t = total > 0 ? lengths[i]! / total : 0;
        const slope =
          (radius(Math.min(t + h, 1))[0] - radius(Math.max(t - h, 0))[0]) /
          Math.max((Math.min(t + h, 1) - Math.max(t - h, 0)) * total, 1e-6);
        normal.addScaledVector(tangent, -Math.max(Math.min(slope, 2), -2)).normalize();
      }
      shape.normals.push(normal.x, normal.y, normal.z);
    }
    return first;
  };
  const rings: number[] = [];
  let startCap = 0;
  let endCap = 0;
  for (let i = 0; i < n; i++) {
    tangentAt(i);
    if (i === 0) {
      const start = reference ?? (Math.abs(tangent.dot(X)) > 0.9 ? Y : X);
      u.copy(start).addScaledVector(tangent, -start.dot(tangent)).normalize();
    } else {
      // Carry the section along without twisting it.
      u.addScaledVector(tangent, -u.dot(tangent)).normalize();
    }
    v.crossVectors(tangent, u);
    if (i === 0 && !closed) startCap = ring(i, -1);
    rings.push(ring(i, 0));
    if (i === n - 1 && !closed) endCap = ring(i, 1);
  }
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const a = rings[i]!;
    const b = rings[(i + 1) % n]!;
    for (let k = 0; k < around; k++) {
      const k1 = (k + 1) % around;
      shape.indices.push(a + k, a + k1, b + k, b + k, a + k1, b + k1);
    }
  }
  if (!closed) {
    for (let k = 1; k < around - 1; k++) {
      shape.indices.push(startCap, startCap + k + 1, startCap + k);
      shape.indices.push(endCap, endCap + k, endCap + k + 1);
    }
  }
  return shape;
}

/** A straight round tube, tapering if two radii are given. */
export function rod(a: Vector3, b: Vector3, r0: number, r1 = r0, around = 10): Shape {
  return sweep([a, b], (t) => [r0 + (r1 - r0) * t, r0 + (r1 - r0) * t], { around });
}

/**
 * Turned on a lathe about the x axis. `profile` lists [radius, x] going round
 * the section counterclockwise as seen with x to the right and radius up:
 * the surface faces the left of the direction of travel. Corners sharper than
 * about 40 degrees stay sharp.
 */
export function lathe(profile: [number, number][], segments: number, closed = false): Shape {
  const shape: Shape = { positions: [], normals: [], indices: [] };
  const count = profile.length;
  const edges = closed ? count : count - 1;
  const direction = (i: number): [number, number] => {
    const [r0, x0] = profile[i % count]!;
    const [r1, x1] = profile[(i + 1) % count]!;
    const length = Math.hypot(r1 - r0, x1 - x0) || 1;
    // The left of (dx, dr) is (-dr, dx), as [radial, axial].
    return [(x1 - x0) / length, -(r1 - r0) / length];
  };
  for (let e = 0; e < edges; e++) {
    const own = direction(e);
    const soften = (other: number): [number, number] => {
      if (!closed && (other < 0 || other >= edges)) return own;
      const near = direction((other + edges) % edges);
      if (own[0] * near[0] + own[1] * near[1] < 0.77) return own;
      const sum: [number, number] = [own[0] + near[0], own[1] + near[1]];
      const length = Math.hypot(...sum);
      return [sum[0] / length, sum[1] / length];
    };
    const base = shape.positions.length / 3;
    const ends = [
      { point: profile[e]!, normal: soften(e - 1) },
      { point: profile[(e + 1) % count]!, normal: soften(e + 1) },
    ];
    for (const { point, normal } of ends) {
      for (let k = 0; k <= segments; k++) {
        const a = (k / segments) * 2 * Math.PI;
        const c = Math.cos(a);
        const s = Math.sin(a);
        shape.positions.push(point[1], point[0] * c, point[0] * s);
        shape.normals.push(normal[1], normal[0] * c, normal[0] * s);
      }
    }
    const row = segments + 1;
    for (let k = 0; k < segments; k++) {
      const a = base + k;
      const b = base + row + k;
      shape.indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return shape;
}

/** A toothed disc about the x axis, with a round hole. */
export function gear(teeth: number, pitchRadius: number, hole: number, thickness: number): Shape {
  const shape: Shape = { positions: [], normals: [], indices: [] };
  const steps = teeth * 4;
  const outer = (k: number) => pitchRadius + ((k & 3) < 2 ? 0.003 : -0.0035);
  const push = (x: number, r: number, k: number, n: [number, number, number]) => {
    const a = (k / steps) * 2 * Math.PI;
    shape.positions.push(x, r * Math.cos(a), r * Math.sin(a));
    shape.normals.push(...n);
    return shape.positions.length / 3 - 1;
  };
  const quad = (a: number, b: number, c: number, d: number) =>
    shape.indices.push(a, b, c, c, b, d);
  for (let k = 0; k < steps; k++) {
    const angle = ((k + 0.5) / steps) * 2 * Math.PI;
    const n: [number, number, number] = [0, Math.cos(angle), Math.sin(angle)];
    for (const side of [1, -1] as const) {
      const x = (side * thickness) / 2;
      const a = push(x, hole, k, [side, 0, 0]);
      const b = push(x, outer(k), k, [side, 0, 0]);
      const c = push(x, hole, k + 1, [side, 0, 0]);
      const d = push(x, outer(k + 1), k + 1, [side, 0, 0]);
      if (side > 0) quad(a, b, c, d);
      else quad(b, a, d, c);
    }
    const h = thickness / 2;
    const a = push(-h, outer(k), k, n);
    const b = push(-h, outer(k + 1), k + 1, n);
    const c = push(h, outer(k), k, n);
    const d = push(h, outer(k + 1), k + 1, n);
    quad(a, b, c, d);
  }
  return shape;
}

/** Points along a smooth curve through `through`, evenly enough spaced for a sweep. */
export function curve(through: Vector3[], perSpan: number): Vector3[] {
  const points: Vector3[] = [];
  const n = through.length;
  const p = (i: number) => through[Math.min(Math.max(i, 0), n - 1)]!;
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < perSpan; k++) {
      points.push(catmullRom(p(i - 1), p(i), p(i + 1), p(i + 2), k / perSpan));
    }
  }
  points.push(through[n - 1]!.clone());
  return points;
}

function catmullRom(a: Vector3, b: Vector3, c: Vector3, d: Vector3, t: number): Vector3 {
  const f = (p: number, q: number, r: number, s: number) =>
    q + 0.5 * t * (r - p + t * (2 * p - 5 * q + 4 * r - s + t * (3 * (q - r) + s - p)));
  return new Vector3(f(a.x, b.x, c.x, d.x), f(a.y, b.y, c.y, d.y), f(a.z, b.z, c.z, d.z));
}
