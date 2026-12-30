import { Color } from 'three/webgpu';
import { SURFACE, type Point, type ShapeBuilder, type Surface } from './shapes';

/** What buildings are put together from: walls with a roof, and what is let into a wall. */

export const STONE = new Color(0x9a9184);
export const PALE_STONE = new Color(0xb9b1a4);
export const GLASS = new Color(0x1c2328);
export const FRAME = new Color(0xe8e5dc);
export const TIMBER = new Color(0x7b6247);
export const DARK_TIMBER = new Color(0x4f3d2c);
/** Inside, where no light gets. */
export const DARKNESS = new Color(0x14110f);

/** Foundations reach this far down, more than the ground may fall across a building. */
export const FOUNDATION = 2.6;

/** Height of the ground at a place in a building's own frame, relative to its floor. */
export type Footing = (x: number, z: number) => number;

/** A place on a wall: to the right as seen from outside, up, and out from it. */
export type Wall = (u: number, v: number, out: number) => Point;

/** The front, right, back and left wall of a box, which reaches so far from its middle. */
export function wallsOf(x: number, z: number, halfX: number, halfZ: number): readonly [Wall, Wall, Wall, Wall] {
  return [
    (u, v, out) => [x + u, v, z + halfZ + out],
    (u, v, out) => [x + halfX + out, v, z - u],
    (u, v, out) => [x - u, v, z - halfZ - out],
    (u, v, out) => [x - halfX - out, v, z + u],
  ];
}

type Outline = readonly (readonly [u: number, v: number])[];

export const panel = (shapes: ShapeBuilder, wall: Wall, outline: Outline, out: number, color: Color, surface: Surface) =>
  shapes.face(outline.map(([u, v]) => wall(u, v, out)), color, surface);

export const oblong = (u: number, v: number, w: number, h: number): Outline =>
  [[u - w / 2, v], [u + w / 2, v], [u + w / 2, v + h], [u - w / 2, v + h]];

/** Upright, with a round top. */
export function arch(u: number, v: number, w: number, h: number, steps = 6): Outline {
  const r = w / 2;
  const top = Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i / steps) * Math.PI;
    return [u + Math.cos(a) * r, v + h - r + Math.sin(a) * r] as const;
  });
  return [[u - r, v], [u + r, v], ...top];
}

export const disc = (u: number, v: number, r: number, sides: number): Outline =>
  Array.from({ length: sides }, (_, i) => [u + Math.cos((i / sides) * Math.PI * 2) * r, v + Math.sin((i / sides) * Math.PI * 2) * r] as const);

/** A flat strip on a wall from one place to another: a beam, or the hand of a clock. */
export function strip(shapes: ShapeBuilder, wall: Wall, a: readonly [number, number], b: readonly [number, number], width: number, out: number, color: Color, surface: Surface): void {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [x, y] = [(-(b[1] - a[1]) / length) * (width / 2), ((b[0] - a[0]) / length) * (width / 2)];
  panel(shapes, wall, [[a[0] - x, a[1] - y], [b[0] - x, b[1] - y], [b[0] + x, b[1] + y], [a[0] + x, a[1] + y]], out, color, surface);
}

/** Walls with gables at both ends, and a roof with overhanging eaves. */
export function gabled(
  shapes: ShapeBuilder,
  length: number,
  depth: number,
  eaves: number,
  rise: number,
  wall: Color,
  surface: Surface,
  roof: Color,
): void {
  const a = length / 2;
  const b = depth / 2;
  shapes.box(0, -FOUNDATION, 0, length + 0.14, FOUNDATION + 0.45, depth + 0.14, STONE, SURFACE.stone);
  shapes.face([[-a, 0.4, b], [a, 0.4, b], [a, eaves, b], [-a, eaves, b]], wall, surface);
  shapes.face([[a, 0.4, -b], [-a, 0.4, -b], [-a, eaves, -b], [a, eaves, -b]], wall, surface);
  shapes.face([[a, 0.4, b], [a, 0.4, -b], [a, eaves, -b], [a, eaves + rise, 0], [a, eaves, b]], wall, surface);
  shapes.face([[-a, 0.4, -b], [-a, 0.4, b], [-a, eaves, b], [-a, eaves + rise, 0], [-a, eaves, -b]], wall, surface);

  const over = 0.55;
  const slope = rise / b;
  const thick = 0.2;
  const c = a + 0.45;
  const e = b + over;
  const low = eaves - over * slope + 0.06;
  const top = eaves + rise + 0.06;
  for (const s of [1, -1] as const) {
    // Seen from outside, both roof halves run left to right along the eaves.
    shapes.face([[-c * s, low + thick, e * s], [c * s, low + thick, e * s], [c * s, top + thick, 0], [-c * s, top + thick, 0]], roof, SURFACE.tiles);
    shapes.face([[-c * s, low, e * s], [c * s, low, e * s], [c * s, low + thick, e * s], [-c * s, low + thick, e * s]], DARK_TIMBER, SURFACE.paint);
    shapes.face([[c * s, low, e * s], [-c * s, low, e * s], [-c * s, top, 0], [c * s, top, 0]], DARK_TIMBER, SURFACE.wood);
    for (const end of [1, -1] as const) {
      const points = [[c * end, low, e * s], [c * end, top, 0], [c * end, top + thick, 0], [c * end, low + thick, e * s]] as const;
      shapes.face(end * s > 0 ? points : [...points].reverse(), DARK_TIMBER, SURFACE.paint);
    }
  }
}

/** A roof of four slopes, or a spire, over a square with half that side. */
export function pyramid(shapes: ShapeBuilder, x: number, y: number, z: number, half: number, tall: number, color: Color, surface: Surface): void {
  const tip = [x, y + tall, z] as const;
  const c = [[x - half, y, z + half], [x + half, y, z + half], [x + half, y, z - half], [x - half, y, z - half]] as const;
  for (let i = 0; i < 4; i++) shapes.face([c[i]!, c[(i + 1) % 4]!, tip], color, surface);
}
