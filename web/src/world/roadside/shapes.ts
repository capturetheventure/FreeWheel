import { BufferAttribute, BufferGeometry, Color, Vector3 } from 'three/webgpu';
import { hash2 } from '../noise';

/** How the shared material draws a face; see `createRoadsideMaterial`. */
export const SURFACE = {
  paint: 0,
  metal: 1,
  wood: 2,
  stone: 3,
  plaster: 4,
  tiles: 5,
  glass: 6,
  straw: 7,
  masonry: 8,
  gravel: 9,
} as const;
export type Surface = (typeof SURFACE)[keyof typeof SURFACE];

export type Point = readonly [x: number, y: number, z: number];

/**
 * Collects simple shapes into one geometry, so a whole stretch of roadside is
 * a single draw call. Shapes are given in a local frame set by `stand`:
 * x right, y up, z towards whoever comes along the heading.
 */
export class ShapeBuilder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly color: number[] = [];
  private readonly uv: number[] = [];
  private readonly surface: number[] = [];
  private readonly index: number[] = [];
  private x = 0;
  private y = 0;
  private z = 0;
  private cos = 1;
  private sin = 0;

  /** Positions are stored relative to this point. */
  constructor(private readonly origin: Vector3) {}

  stand(x: number, y: number, z: number, heading: number): this {
    this.x = x - this.origin.x;
    this.y = y - this.origin.y;
    this.z = z - this.origin.z;
    this.cos = Math.cos(heading);
    this.sin = Math.sin(heading);
    return this;
  }

  /** Has shapes drawn in a frame of their own, which stands at a place within the present one and is turned clockwise. */
  within(x: number, y: number, z: number, turn: number, draw: () => void): this {
    const { x: ox, y: oy, z: oz, cos, sin } = this;
    this.x = ox + x * cos - z * sin;
    this.y = oy + y;
    this.z = oz + x * sin + z * cos;
    this.cos = cos * Math.cos(turn) - sin * Math.sin(turn);
    this.sin = sin * Math.cos(turn) + cos * Math.sin(turn);
    draw();
    Object.assign(this, { x: ox, y: oy, z: oz, cos, sin });
    return this;
  }

  private toWorld([x, y, z]: Point): Vector3 {
    return new Vector3(
      this.x + x * this.cos - z * this.sin,
      this.y + y,
      this.z + x * this.sin + z * this.cos,
    );
  }

  /** A flat polygon, counterclockwise as seen from its front. uv is in metres. */
  face(points: readonly Point[], color: Color, surface: Surface): this {
    const p = points.map((point) => this.toWorld(point));
    const u = new Vector3().subVectors(p[1]!, p[0]!).normalize();
    const n = new Vector3().subVectors(p[2]!, p[0]!);
    n.crossVectors(u, n).normalize();
    const v = new Vector3().crossVectors(n, u);
    const first = this.position.length / 3;
    const offset = new Vector3();
    for (const point of p) {
      offset.subVectors(point, p[0]!);
      this.vertex(point, n, color, offset.dot(u), offset.dot(v), surface);
    }
    for (let i = 2; i < p.length; i++) this.index.push(first, first + i - 1, first + i);
    return this;
  }

  /** An upright box, centred on x and z, from `y` up. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, color: Color, surface: Surface): this {
    const [x0, x1, y0, y1, z0, z1] = [x - w / 2, x + w / 2, y, y + h, z - d / 2, z + d / 2];
    this.face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], color, surface);
    this.face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], color, surface);
    this.face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], color, surface);
    this.face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], color, surface);
    this.face([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], color, surface);
    return this;
  }

  /**
   * A profile of radii and heights turned about an upright line, from below
   * upwards; `soft` rounds its edges. `axis` lays it down along x or z instead.
   */
  lathe(
    [x, y, z]: Point, profile: readonly (readonly [radius: number, up: number])[], sides: number,
    color: Color, surface: Surface, { soft = false, axis = 'y' }: { soft?: boolean; axis?: 'x' | 'y' | 'z' } = {},
  ): this {
    const slopes = profile.slice(1).map(([r, h], i) => {
      const [r0, h0] = profile[i]!;
      const length = Math.hypot(r - r0, h - h0) || 1;
      return [(h - h0) / length, (r0 - r) / length] as const;
    });
    const turned = (r: number, a: number, up: number): Point =>
      axis === 'y' ? [Math.cos(a) * r, up, Math.sin(a) * r] : axis === 'x' ? [up, Math.cos(a) * r, Math.sin(a) * r] : [Math.cos(a) * r, Math.sin(a) * r, up];
    const n = new Vector3();
    let along = 0;
    slopes.forEach((own, k) => {
      const first = this.position.length / 3;
      const [below, above] = [profile[k]!, profile[k + 1]!];
      const length = Math.hypot(above[0] - below[0], above[1] - below[1]);
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        for (const [end, [r, up]] of [below, above].entries()) {
          const next = soft ? (slopes[k + (end === 0 ? -1 : 1)] ?? own) : own;
          const m = turned(own[0] + next[0], a, own[1] + next[1]);
          n.set(m[0] * this.cos - m[2] * this.sin, m[1], m[0] * this.sin + m[2] * this.cos).normalize();
          const p = turned(r, a, up);
          this.vertex(this.toWorld([x + p[0], y + p[1], z + p[2]]), n, color, a * Math.max(below[0], above[0]), along + end * length, surface);
        }
        if (i === 0) continue;
        const v = first + (i - 1) * 2;
        // A tip has no width, and needs one triangle less.
        if (below[0] > 0) this.index.push(v, v + 1, v + 2);
        if (above[0] > 0) this.index.push(v + 2, v + 1, v + 3);
      }
      along += length;
    });
    return this;
  }

  /** A square bar between two points in world coordinates. */
  bar(a: Vector3, b: Vector3, width: number, height: number, color: Color, surface: Surface): this {
    const along = new Vector3().subVectors(b, a);
    const length = along.length();
    along.divideScalar(length);
    const side = new Vector3(-along.z, 0, along.x).normalize().multiplyScalar(width / 2);
    const up = new Vector3().crossVectors(side, along).normalize().multiplyScalar(height / 2);
    if (up.y < 0) up.negate();
    const at = (p: Vector3, s: number, u: number) =>
      p.clone().sub(this.origin).addScaledVector(side, s).addScaledVector(up, u);
    for (const [s0, u0, s1, u1] of [[1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]] as const) {
      const corners = [at(a, s0, u0), at(b, s0, u0), at(b, s1, u1), at(a, s1, u1)];
      const n = side.clone().multiplyScalar(s0 + s1).add(up.clone().multiplyScalar(u0 + u1)).normalize();
      const first = this.position.length / 3;
      corners.forEach((p, i) =>
        this.vertex(p, n, color, i === 1 || i === 2 ? length : 0, i > 1 ? height : 0, surface),
      );
      this.index.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    return this;
  }

  /**
   * A profile pulled along a line of frames. The profile is in metres away
   * from the road and up.
   */
  sweep(
    frames: readonly { x: number; y: number; z: number; outX: number; outZ: number; lift: number }[],
    profile: readonly (readonly [out: number, up: number])[],
    color: Color,
    surface: Surface,
    /** Roughens the surface, metres. */
    jitter = 0,
  ): this {
    const lengths = [0];
    for (let i = 1; i < profile.length; i++) {
      lengths.push(lengths[i - 1]! + Math.hypot(profile[i]![0] - profile[i - 1]![0], profile[i]![1] - profile[i - 1]![1]));
    }
    // Each strip has its own vertices, for crisp edges between them.
    for (let k = 0; k < profile.length - 1; k++) {
      const [o0, u0] = profile[k]!;
      const [o1, u1] = profile[k + 1]!;
      const length = Math.hypot(o1 - o0, u1 - u0) || 1;
      const nOut = (u0 - u1) / length;
      const nUp = (o1 - o0) / length;
      const first = this.position.length / 3;
      let along = 0;
      frames.forEach((f, i) => {
        if (i > 0) along += Math.hypot(f.x - frames[i - 1]!.x, f.z - frames[i - 1]!.z);
        const n = new Vector3(f.outX * nOut, nUp, f.outZ * nOut);
        for (const [e, o, u] of [[k, o0, u0], [k + 1, o1, u1]] as const) {
          // The same corner moves the same way on both strips it belongs to.
          const wobble = jitter === 0 ? 0 : (hash2(i, e, 500) - 0.5) * 2 * jitter;
          this.vertex(
            new Vector3(
              f.x + f.outX * (o + wobble) - this.origin.x,
              f.y + u * f.lift + (e > 0 && e < profile.length - 1 ? wobble : 0) - this.origin.y,
              f.z + f.outZ * (o + wobble) - this.origin.z,
            ),
            n,
            color,
            along,
            lengths[e]!,
            surface,
          );
        }
        if (i > 0) {
          const a = first + (i - 1) * 2;
          this.index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        }
      });
    }
    return this;
  }

  /** A round patch with a ragged edge that lies on the ground, in world coordinates. */
  patch(x: number, z: number, radius: number, height: (x: number, z: number) => number, color: Color, surface: Surface): this {
    const RINGS = [0, 0.35, 0.7, 0.95, 1.08];
    const around = 16;
    const first = this.position.length / 3;
    const up = new Vector3(0, 1, 0);
    RINGS.forEach((ring, k) => {
      for (let i = 0; i < around; i++) {
        const a = (i / around) * Math.PI * 2;
        const r = ring * radius * (0.86 + 0.28 * hash2(i, Math.round(x + z), 501));
        const [px, pz] = [x + Math.cos(a) * r, z + Math.sin(a) * r];
        const y = height(px, pz) + (k === RINGS.length - 1 ? -0.12 : 0.05);
        this.vertex(new Vector3(px - this.origin.x, y - this.origin.y, pz - this.origin.z), up, color, px - x, pz - z, surface);
        if (k === 0) continue;
        const [b, c] = [first + (k - 1) * around, (i + 1) % around];
        this.index.push(b + i, b + around + c, b + around + i, b + i, b + c, b + around + c);
      }
    });
    return this;
  }

  /** A finished shape in the local frame, with its own smooth normals. */
  mesh(points: readonly Vector3[], normals: readonly Vector3[], index: readonly number[], scale: number, color: Color, surface: Surface): this {
    const first = this.position.length / 3;
    const n = new Vector3();
    points.forEach((p, i) => {
      const at = this.toWorld([p.x * scale, p.y * scale, p.z * scale]);
      const m = normals[i]!;
      n.set(m.x * this.cos - m.z * this.sin, m.y, m.x * this.sin + m.z * this.cos);
      this.vertex(at, n, color, (p.x + p.z * 0.6) * scale, (p.y + p.z * 0.5) * scale, surface);
    });
    for (const i of index) this.index.push(first + i);
    return this;
  }

  private vertex(p: Vector3, n: Vector3, color: Color, u: number, v: number, surface: Surface): void {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    this.color.push(color.r, color.g, color.b);
    this.uv.push(u, v);
    this.surface.push(surface);
  }

  get triangles(): number {
    return this.index.length / 3;
  }

  get empty(): boolean {
    return this.index.length === 0;
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3));
    geometry.setAttribute('tint', new BufferAttribute(new Float32Array(this.color), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    geometry.setAttribute('surface', new BufferAttribute(new Float32Array(this.surface), 1));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    return geometry;
  }
}
