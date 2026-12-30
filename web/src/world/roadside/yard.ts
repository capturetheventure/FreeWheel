import { Color } from 'three/webgpu';
import type { Thing, Track } from './plan';
import { SURFACE, type ShapeBuilder } from './shapes';
import { DARK_TIMBER, STONE, TIMBER, type Footing } from './walls';

/** What people leave standing round a farm, and the way there. */

const PAINT = [0xa33a26, 0x2f6b3c, 0x2f5a86, 0xc07a2a].map((c) => new Color(c));
const RUBBER = new Color(0x1d1d1e);
const IRON = new Color(0x55585a);
const RIM = new Color(0xd9cfa8);
const BARK = new Color(0x5f4d3a);
const CUT = new Color(0xc9a873);
const WATER = new Color(0x35434a);
const SOIL = new Color(0x4d3b2a);
const LEAVES = new Color(0x49682c);
const PICKET = [0xe2ddd0, 0x8a7a63].map((c) => new Color(c));
const STRAW = new Color(0xc2a75e);

/** Half the garden's size. */
export const GARDEN = [4.6, 2.8] as const;

export function addThing(shapes: ShapeBuilder, { x, y, z, heading, kind, tone }: Thing, footing: Footing): void {
  shapes.stand(x, y, z, heading);
  const paint = PAINT[Math.floor(tone * 401) % PAINT.length]!;
  if (kind === 'tractor') tractor(shapes, paint);
  else if (kind === 'trailer') trailer(shapes, paint, tone);
  else if (kind === 'woodpile') woodpile(shapes);
  else if (kind === 'trough') trough(shapes);
  else if (kind === 'lamp') lamp(shapes);
  else garden(shapes, PICKET[Math.floor(tone * 53) % 2]!, footing);
}

function wheel(shapes: ShapeBuilder, x: number, z: number, r: number, wide: number, rim: Color): void {
  // Outwards, so the inside of it, which nobody sees, can stay open.
  const s = Math.sign(z);
  shapes.lathe([x, r, z], [[r * 0.9, -wide / 2], [r, -wide / 3], [r, wide / 3], [r * 0.9, wide / 2]].map(([a, b]) => [a!, b!] as const), 14, RUBBER, SURFACE.straw, { axis: 'z' });
  for (const [radius, out, color] of [[r * 0.9, 0.5, RUBBER], [r * 0.58, 0.53, rim], [r * 0.2, 0.62, IRON]] as const) {
    const ring = Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * Math.PI * 2 * s;
      return [x + Math.cos(a) * radius, r + Math.sin(a) * radius, z + s * wide * out] as const;
    });
    shapes.face(ring, color, SURFACE.paint);
  }
}

/** An old one, narrow, without a cab. It looks along x. */
function tractor(shapes: ShapeBuilder, paint: Color): void {
  for (const s of [-1, 1]) {
    wheel(shapes, -0.85, s * 0.78, 0.72, 0.36, RIM);
    wheel(shapes, 1.15, s * 0.68, 0.4, 0.22, RIM);
    // Mudguards over the large wheels.
    shapes.box(-0.85, 1.46, s * 0.74, 1, 0.06, 0.42, paint, SURFACE.paint);
    shapes.box(-0.33, 1.1, s * 0.74, 0.06, 0.4, 0.42, paint, SURFACE.paint);
  }
  shapes.box(-0.4, 0.55, 0, 1.6, 0.5, 0.5, IRON, SURFACE.metal);
  shapes.box(0.85, 0.72, 0, 1.45, 0.62, 0.56, paint, SURFACE.paint);
  shapes.box(1.585, 0.76, 0, 0.03, 0.5, 0.42, IRON, SURFACE.metal);
  shapes.box(1.15, 0.36, 0, 0.12, 0.12, 1.2, IRON, SURFACE.metal);
  shapes.box(1.1, 1.3, 0.16, 0.07, 0.75, 0.07, IRON, SURFACE.metal);
  for (const s of [-1, 1]) shapes.box(1.5, 1.1, s * 0.36, 0.14, 0.2, 0.18, RIM, SURFACE.metal);
  // Seat and steering wheel.
  shapes.box(-0.8, 1.05, 0, 0.42, 0.12, 0.46, DARK_TIMBER, SURFACE.paint);
  shapes.box(-1, 1.12, 0, 0.07, 0.36, 0.44, DARK_TIMBER, SURFACE.paint);
  shapes.box(0.08, 1.2, 0, 0.05, 0.4, 0.05, IRON, SURFACE.metal);
  shapes.lathe([0.06, 1.6, 0], [[0.23, 0], [0.19, 0.03]], 10, RUBBER, SURFACE.paint);
}

function trailer(shapes: ShapeBuilder, paint: Color, tone: number): void {
  for (const s of [-1, 1]) wheel(shapes, -0.3, s * 0.95, 0.42, 0.24, RIM);
  shapes.box(-0.3, 0.38, 0, 0.12, 0.12, 1.8, IRON, SURFACE.metal);
  shapes.box(0, 0.78, 0, 3.6, 0.14, 1.9, TIMBER, SURFACE.wood);
  for (const s of [-1, 1]) {
    shapes.box(0, 0.9, s * 0.92, 3.6, 0.42, 0.06, paint, SURFACE.wood);
    shapes.box(s * 1.77, 0.9, 0, 0.06, 0.42, 1.8, paint, SURFACE.wood);
  }
  shapes.box(2.5, 0.55, 0, 1.6, 0.1, 0.12, IRON, SURFACE.metal);
  shapes.box(3.1, 0, 0, 0.09, 0.6, 0.09, IRON, SURFACE.metal);
  if (tone % 0.1 < 0.06) {
    for (const x of [-1.1, 0, 1.1]) shapes.box(x, 0.92, 0, 1, 0.75, 1.6, STRAW, SURFACE.straw);
    for (const x of [-0.6, 0.5]) shapes.box(x, 1.67, 0, 1, 0.6, 1.5, STRAW, SURFACE.straw);
  }
}

/** Split logs in rows between two posts, under a board. */
function woodpile(shapes: ShapeBuilder): void {
  shapes.box(0, -0.4, 0, 3.4, 1.75, 0.8, BARK, SURFACE.wood);
  for (const x of [-1.78, 1.78]) shapes.box(x, -0.4, 0, 0.12, 2, 0.7, TIMBER, SURFACE.wood);
  shapes.box(0, 1.42, 0, 3.8, 0.06, 1.1, DARK_TIMBER, SURFACE.wood);
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i < 11; i++) {
      const [x, y, r] = [-1.55 + i * 0.3 + (row % 2) * 0.14, 0.16 + row * 0.27, 0.115 + ((i * 7 + row * 5) % 4) * 0.012];
      for (const s of [-1, 1]) {
        const end = Array.from({ length: 5 }, (_, k) => {
          const a = ((k / 5) * Math.PI * 2 + i) * s;
          return [x + Math.cos(a) * r, y + Math.sin(a) * r, s * 0.415] as const;
        });
        shapes.face(end, CUT, SURFACE.paint);
      }
    }
  }
}

/** Hollowed from stone, with a post that the water comes from. */
function trough(shapes: ShapeBuilder): void {
  for (const s of [-1, 1]) {
    shapes.box(0, -0.4, s * 0.38, 2.4, 1, 0.14, STONE, SURFACE.stone);
    shapes.box(s * 1.13, -0.4, 0, 0.14, 1, 0.64, STONE, SURFACE.stone);
  }
  shapes.box(0, -0.4, 0, 2.2, 0.88, 0.64, WATER, SURFACE.glass);
  shapes.box(-1.4, -0.4, 0, 0.24, 1.75, 0.24, DARK_TIMBER, SURFACE.wood);
  shapes.box(-1.1, 0.95, 0, 0.5, 0.06, 0.06, IRON, SURFACE.metal);
}

/** By the side of a village street. */
function lamp(shapes: ShapeBuilder): void {
  shapes.lathe([0, 0, 0], [[0.13, -0.3], [0.13, 0.5], [0.055, 0.7], [0.045, 3.6]], 8, IRON, SURFACE.metal);
  shapes.lathe([0, 3.6, 0], [[0.1, 0], [0.19, 0.42]], 6, RIM, SURFACE.glass);
  shapes.lathe([0, 4, 0], [[0.27, 0], [0.05, 0.2], [0, 0.32]], 6, IRON, SURFACE.metal);
}

/** Beds behind a picket fence. */
function garden(shapes: ShapeBuilder, tint: Color, footing: Footing): void {
  const [a, b] = GARDEN;
  const lines = [[-a, b, a, b], [a, b, a, -b], [a, -b, -a, -b], [-a, -b, -a, b]] as const;
  for (const [ax, az, bx, bz] of lines) {
    const length = Math.hypot(bx - ax, bz - az);
    const bays = Math.round(length / 2);
    const turn = Math.atan2(bz - az, bx - ax);
    for (let i = 0; i < bays; i++) {
      const at = (t: number) => [ax + ((bx - ax) * t) / bays, az + ((bz - az) * t) / bays] as const;
      const [p, q] = [at(i), at(i + 1)];
      const [y, rise] = [footing(...p), footing(...q) - footing(...p)];
      shapes.within(p[0], y, p[1], turn, () => {
        const w = length / bays;
        shapes.box(0, -0.4, 0, 0.1, 1.5, 0.1, tint, SURFACE.wood);
        for (const v of [0.25, 0.75]) shapes.face([[0, v, -0.03], [w, v + rise, -0.03], [w, v + rise + 0.08, -0.03], [0, v + 0.08, -0.03]], tint, SURFACE.wood);
        for (let k = 1; k < 8; k++) {
          const [x, up] = [(k * w) / 8, (rise * k) / 8];
          shapes.face([[x - 0.05, up + 0.05, 0], [x + 0.05, up + 0.05, 0], [x + 0.05, up + 0.95, 0], [x, up + 1.03, 0], [x - 0.05, up + 0.95, 0]], tint, SURFACE.wood);
        }
      });
    }
  }
  for (const [i, z] of [-1.6, 0, 1.6].entries()) {
    const y = footing(0, z);
    shapes.box(0, y - 0.3, z, a * 2 - 1.6, 0.42, 1, SOIL, SURFACE.straw);
    for (let x = -a + 1.3; x < a - 1; x += 0.75) {
      const tall = 0.18 + 0.12 * ((i * 3 + Math.round(x * 4)) % 3);
      shapes.lathe([x, y + 0.1, z], [[0.3, 0], [0.26, tall], [0, tall * 1.6]], 5, LEAVES, SURFACE.straw);
    }
  }
}

/** Half the width of a track, metres. */
export const TRACK_HALF = 1.35;
/** Two ruts with something green between them; the edges go into the ground. */
const PROFILE = [[-1.55, -0.16], [-1.25, 0.05], [-0.95, 0.035], [-0.5, 0.045], [-0.3, 0.085], [0.3, 0.085], [0.5, 0.045], [0.95, 0.035], [1.25, 0.05], [1.55, -0.16]] as const;

export function addTrack(shapes: ShapeBuilder, { points, yard }: Track, gravel: Color, height: (x: number, z: number) => number): void {
  const frames = points.map((p, i) => {
    const [a, b] = [points[Math.max(i - 1, 0)]!, points[Math.min(i + 1, points.length - 1)]!];
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { ...p, outX: -(b.z - a.z) / length, outZ: (b.x - a.x) / length, lift: 1 };
  });
  const green = gravel.clone().lerp(LEAVES, 0.55);
  shapes.sweep(frames, PROFILE.slice(0, 5), gravel, SURFACE.gravel, 0.02);
  shapes.sweep(frames, PROFILE.slice(4, 6), green, SURFACE.gravel);
  shapes.sweep(frames, PROFILE.slice(5), gravel, SURFACE.gravel, 0.02);
  // Where it ends the ground is worn bare, as far as people walk and turn.
  if (yard) shapes.patch(yard.x, yard.z, yard.radius, height, gravel, SURFACE.gravel);
}
