import { Color } from 'three/webgpu';
import type { Building } from './plan';
import { SURFACE, type ShapeBuilder } from './shapes';

const WALLS = [0xe9e2d2, 0xf0ead9, 0xe0cfae, 0xd9c4a2, 0xe6ddd0].map((c) => new Color(c));
const ROOFS = [0x8c4a33, 0x7a4030, 0x6b4a3c, 0x5b5450, 0x95573b].map((c) => new Color(c));
const SHUTTERS = [0x3f5a3c, 0x6b3a2c, 0x46586b, 0x5c4630].map((c) => new Color(c));
const STONE = new Color(0x9a9184);
const GLASS = new Color(0x1c2328);
const FRAME = new Color(0xe8e5dc);
const TIMBER = new Color(0x7b6247);
const DARK_TIMBER = new Color(0x4f3d2c);
const SHINGLES = [0x7d776d, 0x6b645a, 0x857a6b].map((c) => new Color(c));
const SUNBURNT = [0x5a4331, 0x6d5039, 0x4b392b].map((c) => new Color(c));
const PALE_STONE = new Color(0xb9b1a4);

/** Foundations reach this far down, more than the ground may fall across a building. */
const FOUNDATION = 2.6;

export function addBuilding(shapes: ShapeBuilder, building: Building): void {
  const { x, y, z, heading, kind, tone } = building;
  shapes.stand(x, y, z, heading);
  const pick = <T>(list: readonly T[], shift: number): T =>
    list[Math.floor(tone * 997 + shift) % list.length]!;
  const wall = pick(WALLS, 0);
  const roof = pick(ROOFS, 3);
  if (kind === 'house') house(shapes, wall, roof, pick(SHUTTERS, 1), tone);
  else if (kind === 'barn') barn(shapes, roof);
  else if (kind === 'chapel') chapel(shapes, wall, roof);
  else if (kind === 'hut') hut(shapes, pick(SUNBURNT, 0), pick(SHINGLES, 2), pick(SHUTTERS, 1));
  else if (kind === 'hay barn') hayBarn(shapes, pick(SUNBURNT, 1), pick(SHINGLES, 0));
  else shrine(shapes, pick(SHINGLES, 1));
}

/** Mountain hut: a stone ground floor, sunburnt boards above, a shallow roof and a balcony. */
function hut(shapes: ShapeBuilder, timber: Color, roof: Color, shutter: Color): void {
  const length = 12;
  const depth = 9;
  gabled(shapes, length, depth, 5, 2.5, timber, SURFACE.wood, roof);
  shapes.box(0, 0, 0, length + 0.24, 2.7, depth + 0.24, PALE_STONE, SURFACE.masonry);
  for (const side of [1, -1] as const) {
    const wall = side * (depth / 2 + 0.13);
    for (const x of [-4.2, -1.9, 1.9, 4.2]) window(shapes, x, 1, wall, side, shutter);
    for (const x of [-4.2, -1.4, 1.4, 4.2]) window(shapes, x, 3.3, (side * depth) / 2, side, shutter);
  }
  shapes.box(0, 0.3, depth / 2 + 0.17, 1.2, 2.1, 0.08, DARK_TIMBER, SURFACE.wood);
  // Balcony along the front.
  const front = depth / 2 + 0.65;
  shapes.box(0, 2.72, front, length - 0.6, 0.14, 1.1, timber, SURFACE.wood);
  for (const y of [3.15, 3.6]) shapes.box(0, y, front + 0.5, length - 0.6, 0.11, 0.07, DARK_TIMBER, SURFACE.wood);
  for (let i = 0; i <= 8; i++) {
    shapes.box(((i - 4) * (length - 0.8)) / 8, 2.8, front + 0.5, 0.09, 0.9, 0.09, DARK_TIMBER, SURFACE.wood);
  }
  shapes.box(2.6, 6.2, -1.1, 0.8, 1.7, 0.8, PALE_STONE, SURFACE.stone);
  // Firewood under the eaves.
  shapes.box(-length / 2 - 0.42, 0, 0.5, 0.6, 1.5, 4.5, TIMBER, SURFACE.wood);
}

/** A hay barn of logs on a stone footing. */
function hayBarn(shapes: ShapeBuilder, timber: Color, roof: Color): void {
  gabled(shapes, 6.4, 5, 2.9, 1.7, timber, SURFACE.wood, roof);
  shapes.box(0, 0, 0, 6.5, 0.7, 5.1, PALE_STONE, SURFACE.masonry);
  shapes.box(0.6, 0.7, 2.52, 1.7, 1.9, 0.1, DARK_TIMBER, SURFACE.wood);
  // Log ends crossing at the corners.
  for (const x of [-3.2, 3.2]) for (const z of [-2.5, 2.5]) shapes.box(x, 0.7, z, 0.34, 2.2, 0.34, timber, SURFACE.wood);
}

/** A white chapel for a dozen people, with a bell in an open turret. */
function shrine(shapes: ShapeBuilder, roof: Color): void {
  gabled(shapes, 5.6, 4.2, 3, 2.6, WALLS[1]!, SURFACE.plaster, roof);
  for (const side of [1, -1] as const) window(shapes, 0.6, 1.3, side * 2.1, side, null);
  shapes.box(-2.84, 0.3, 0, 0.1, 2.1, 1.1, DARK_TIMBER, SURFACE.wood);
  const x = -2;
  for (const dx of [-0.42, 0.42]) for (const dz of [-0.42, 0.42]) shapes.box(x + dx, 5, dz, 0.13, 1.5, 0.13, DARK_TIMBER, SURFACE.wood);
  shapes.box(x, 5.6, 0, 0.36, 0.42, 0.36, FRAME, SURFACE.metal);
  const tip = [x, 8.2, 0] as const;
  const c = [[x - 0.7, 6.45, 0.7], [x + 0.7, 6.45, 0.7], [x + 0.7, 6.45, -0.7], [x - 0.7, 6.45, -0.7]] as const;
  for (let i = 0; i < 4; i++) shapes.face([c[i]!, c[(i + 1) % 4]!, tip], roof, SURFACE.tiles);
}

/** Walls with gables at both ends, and a roof with overhanging eaves. */
function gabled(
  shapes: ShapeBuilder,
  length: number,
  depth: number,
  eaves: number,
  rise: number,
  wall: Color,
  surface: typeof SURFACE.plaster | typeof SURFACE.wood | typeof SURFACE.stone,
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

/** `side` 1 is the front (towards +z), -1 the back. */
function window(shapes: ShapeBuilder, x: number, y: number, z: number, side: 1 | -1, shutter: Color | null): void {
  const w = 0.95;
  const h = 1.25;
  const out = (d: number) => z + d * side;
  const rect = (x0: number, x1: number, y0: number, y1: number, d: number) => {
    const p = [[x0, y0, out(d)], [x1, y0, out(d)], [x1, y1, out(d)], [x0, y1, out(d)]] as const;
    return side === 1 ? p : ([p[1], p[0], p[3], p[2]] as const);
  };
  shapes.face(rect(x - w / 2 - 0.09, x + w / 2 + 0.09, y - 0.09, y + h + 0.09, 0.025), FRAME, SURFACE.paint);
  for (const half of [-1, 1]) {
    const middle = x + (half * w) / 4;
    shapes.face(rect(middle - w / 4 + 0.03, middle + w / 4 - 0.03, y + 0.02, y + h - 0.02, 0.04), GLASS, SURFACE.glass);
    if (shutter) {
      const outer = x + half * (w / 2 + 0.36);
      shapes.box(outer, y - 0.05, out(0.04), 0.46, h + 0.1, 0.05, shutter, SURFACE.wood);
    }
  }
  shapes.box(x, y - 0.17, out(0.08), w + 0.3, 0.08, 0.2, STONE, SURFACE.paint);
}

function house(shapes: ShapeBuilder, wall: Color, roof: Color, shutter: Color, tone: number): void {
  const length = 10.5 + 2.5 * tone;
  const depth = 7.8;
  gabled(shapes, length, depth, 5.2, 3.4, wall, SURFACE.plaster, roof);
  for (const side of [1, -1] as const) {
    for (let i = -2; i <= 2; i++) {
      const x = (i * length) / 5.4;
      window(shapes, x, 3.45, (side * depth) / 2, side, shutter);
      if (i !== 0 || side === -1) window(shapes, x, 1.05, (side * depth) / 2, side, shutter);
    }
  }
  shapes.box(0, 0.3, depth / 2 + 0.03, 1.15, 2.25, 0.08, shutter, SURFACE.wood);
  shapes.box(0, 0, depth / 2 + 0.6, 1.8, 0.32, 1.2, STONE, SURFACE.stone);
  shapes.box(length * 0.27, 7.1, -0.9, 0.75, 2.4, 0.75, STONE, SURFACE.stone);
}

function barn(shapes: ShapeBuilder, roof: Color): void {
  const length = 17;
  const depth = 10;
  gabled(shapes, length, depth, 4.6, 3.9, TIMBER, SURFACE.wood, roof);
  // Stone up to hip height, and a double door.
  shapes.box(0, 0, 0, length + 0.1, 1.3, depth + 0.1, STONE, SURFACE.stone);
  for (const side of [1, -1] as const) {
    shapes.box(1.5, 0.05, (side * depth) / 2, 4, 3.7, 0.24, DARK_TIMBER, SURFACE.wood);
    shapes.box(1.5, 0.05, (side * depth) / 2, 0.09, 3.7, 0.3, TIMBER, SURFACE.wood);
  }
}

function chapel(shapes: ShapeBuilder, wall: Color, roof: Color): void {
  const length = 10;
  gabled(shapes, length, 5.8, 4.4, 3.3, wall, SURFACE.plaster, roof);
  for (const side of [1, -1] as const) {
    for (const x of [-1, 1.2, 3.3]) window(shapes, x, 1.7, side * 2.9, side, null);
  }
  // Tower with a pointed roof.
  const t = 1.6;
  const x = -length / 2 - t + 0.2;
  shapes.box(x, -FOUNDATION, 0, t * 2, FOUNDATION + 9.4, t * 2, wall, SURFACE.plaster);
  const o = t + 0.25;
  const tip = [x, 15.2, 0] as const;
  const c = [[x - o, 9.3, o], [x + o, 9.3, o], [x + o, 9.3, -o], [x - o, 9.3, -o]] as const;
  for (let i = 0; i < 4; i++) shapes.face([c[i]!, c[(i + 1) % 4]!, tip], roof, SURFACE.tiles);
  for (const side of [1, -1] as const) {
    shapes.box(x, 7.1, side * t, 0.8, 1.4, 0.08, DARK_TIMBER, SURFACE.wood);
  }
  shapes.box(x - t, 0.3, 0, 0.1, 2.3, 1.3, DARK_TIMBER, SURFACE.wood);
}
