import { Color } from 'three/webgpu';
import { window } from './buildings';
import { SURFACE, type ShapeBuilder } from './shapes';
import {
  DARK_TIMBER, disc, FOUNDATION, FRAME, gabled, GLASS, oblong, PALE_STONE, panel, STONE, strip, TIMBER, wallsOf, type Footing, type Wall,
} from './walls';

/** What a world has one of: a refuge on the pass, a roadhouse in the desert, a lighthouse on its headland. */

const RED = new Color(0xa8321f);
const WHITE = new Color(0xeceae2);
const CREAM = new Color(0xe4d8b8);
const BOARDS = new Color(0xc9b78c);
const GREEN = new Color(0x3f6a5a);
const IRON = new Color(0x5a5d5f);
const ZINC = new Color(0xa7aaa8);
const RUST = new Color(0x9a6a4c);
const SHEET = new Color(0x8d918f);
const CONCRETE = new Color(0xa49e92);
const LAMP = new Color(0xf5e3a0);
const LARCH = new Color(0x6d4a30);
const PARASOLS = [RED, CREAM, new Color(0x35603f)];
const FLAGS = [[RED, WHITE], [new Color(0x2c4f8f), new Color(0xe2b93b)], [new Color(0x35703f), WHITE, RED]] as const;

/** Cloth in the wind, in bands from top to bottom, on a pole. */
function flag(shapes: ShapeBuilder, x: number, z: number, bottom: number, tall: number, bands: readonly Color[], phase: number): void {
  shapes.lathe([x, bottom, z], [[0.06, 0], [0.045, tall], [0, tall + 0.1]], 6, WHITE, SURFACE.paint);
  const [long, high, pieces] = [2.3, 1.4, 6];
  const at = (i: number, v: number) => {
    const u = i / pieces;
    return [x + 0.05 + long * u * 0.95, bottom + tall - 0.1 - v * high - 0.24 * u * u, z + 0.26 * u * Math.sin(u * 7 + phase + v * 0.6)] as const;
  };
  bands.forEach((color, k) => {
    const [top, low] = [k / bands.length, (k + 1) / bands.length];
    for (let i = 0; i < pieces; i++) shapes.face([at(i, low), at(i + 1, low), at(i + 1, top), at(i, top)], color, SURFACE.paint);
  });
}

function table(shapes: ShapeBuilder, x: number, z: number, parasol: Color | null): void {
  shapes.box(x, 0.68, z, 1.9, 0.07, 0.75, LARCH, SURFACE.wood);
  for (const s of [-1, 1]) {
    shapes.box(x, 0.4, z + s * 0.72, 1.9, 0.06, 0.28, LARCH, SURFACE.wood);
    shapes.box(x + s * 0.7, 0, z, 0.08, 0.68, 1.5, LARCH, SURFACE.wood);
  }
  if (!parasol) return;
  shapes.box(x, 0, z, 0.05, 2.5, 0.05, FRAME, SURFACE.paint);
  shapes.lathe([x, 2.05, z], [[1.5, 0], [0, 0.55]], 8, parasol, SURFACE.paint);
}

/** Middle of the house, and of the terrace before it. */
const HOUSE_AT = -4.2;
const TERRACE_AT = 5;
/** Up here nothing is level. */
const DEEP = 3.8;

/** A refuge of stone and larch with three floors, a terrace towards the road and flags in the wind. */
export function refuge(shapes: ShapeBuilder, tone: number): void {
  const [length, depth, eaves] = [17, 9.6, 8];
  shapes.within(0, 0, HOUSE_AT, 0, () => {
    shapes.box(0, -DEEP, 0, length + 0.26, DEEP, depth + 0.26, PALE_STONE, SURFACE.masonry);
    gabled(shapes, length, depth, eaves, 3.1, LARCH, SURFACE.wood, SHEET);
    shapes.box(0, 0, 0, length + 0.26, 5.3, depth + 0.26, PALE_STONE, SURFACE.masonry);
    for (const side of [1, -1] as const) {
      const wall = side * (depth / 2 + 0.14);
      for (const [floor, y] of [1.05, 3.55, 6.1].entries()) {
        for (const x of [-7, -4.7, -2.3, 2.3, 4.7, 7]) window(shapes, x, y, floor === 2 ? (side * depth) / 2 : wall, side, RED);
      }
    }
    const front = depth / 2 + 0.14;
    shapes.box(0, 0.05, front, 1.5, 2.35, 0.1, DARK_TIMBER, SURFACE.wood);
    shapes.box(0, 2.6, front + 0.6, 2.6, 0.12, 1.3, LARCH, SURFACE.wood);
    // The name over the door is too far away to read.
    shapes.box(0, 3.65, front + 0.03, 2.4, 0.95, 0.1, DARK_TIMBER, SURFACE.wood);
    panel(shapes, wallsOf(0, 0, 0, front + 0.1)[0], oblong(0, 3.78, 2.1, 0.68), 0, CREAM, SURFACE.paint);
    for (const x of [-5.6, 5.2]) shapes.box(x, eaves + 0.6, -1.4, 0.9, 3.4, 0.9, PALE_STONE, SURFACE.masonry);
  });
  const [half, deep] = [9, 4.2];
  shapes.box(0, -DEEP, TERRACE_AT, half * 2, DEEP + 0.05, deep * 2, PALE_STONE, SURFACE.masonry);
  const edge = TERRACE_AT + deep - 0.12;
  for (const y of [0.5, 0.95]) {
    shapes.box(0, y, edge, half * 2, 0.1, 0.07, LARCH, SURFACE.wood);
    for (const s of [-1, 1]) shapes.box(s * (half - 0.05), y, TERRACE_AT, 0.07, 0.1, deep * 2, LARCH, SURFACE.wood);
  }
  for (let i = 0; i <= 8; i++) shapes.box(((i - 4) * (half - 0.08)) / 4, 0, edge, 0.11, 1.12, 0.11, LARCH, SURFACE.wood);
  for (const [i, x] of [-6.2, -2.4, 2.4, 6.2].entries()) {
    table(shapes, x, 4.2, PARASOLS[(i + Math.floor(tone * 31)) % PARASOLS.length]!);
    if (i % 3 === 0) table(shapes, x, 7, null);
  }
  FLAGS.forEach((bands, i) => flag(shapes, -half + 0.5 + i * 2.9, edge - 0.25, 0, 7.4, bands, tone * 9 + i * 1.7));
}

/** Letters of straight strokes, on a grid of 2 by 4. */
const LETTERS: Record<string, readonly (readonly [number, number, number, number])[]> = {
  F: [[0, 0, 0, 4], [0, 4, 2, 4], [0, 2, 1.5, 2]],
  U: [[0, 0, 0, 4], [0, 0, 2, 0], [2, 0, 2, 4]],
  E: [[0, 0, 0, 4], [0, 4, 2, 4], [0, 2, 1.5, 2], [0, 0, 2, 0]],
  L: [[0, 0, 0, 4], [0, 0, 2, 0]],
};

function write(shapes: ShapeBuilder, wall: Wall, text: string, bottom: number, size: number, color: Color): void {
  [...text].forEach((letter, i) => {
    const left = (i - text.length / 2) * 3 * size + size / 2;
    for (const [ax, ay, bx, by] of LETTERS[letter]!) {
      // Strokes meet in full corners.
      const [dx, dy] = [Math.sign(bx - ax) * 0.25 * size, Math.sign(by - ay) * 0.25 * size];
      strip(shapes, wall, [left + ax * size - dx, bottom + ay * size - dy], [left + bx * size + dx, bottom + by * size + dy], size * 0.5, 0.02, color, SURFACE.paint);
    }
  });
}

/** A strut between two places in the present frame: two blades crossing each other. */
function strut(shapes: ShapeBuilder, a: readonly [number, number, number], b: readonly [number, number, number], w: number, color: Color): void {
  for (const [dx, dz] of [[w / 2, 0], [0, w / 2]] as const) {
    shapes.face([[a[0] - dx, a[1], a[2] - dz], [a[0] + dx, a[1], a[2] + dz], [b[0] + dx, b[1], b[2] + dz], [b[0] - dx, b[1], b[2] - dz]], color, SURFACE.metal);
  }
}

/** A wind pump: a lattice tower with a wheel of many blades. */
function windPump(shapes: ShapeBuilder): void {
  const [foot, head, tall] = [1.25, 0.18, 9];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
  const at = (i: number, t: number) => {
    const [x, z] = corners[i % 4]!;
    const r = foot + (head - foot) * t;
    return [x * r, -0.5 + (tall + 0.5) * t, z * r] as const;
  };
  for (let i = 0; i < 4; i++) {
    strut(shapes, at(i, 0), at(i, 1), 0.11, ZINC);
    for (const [low, high] of [[0.08, 0.38], [0.38, 0.66], [0.66, 0.9]] as const) {
      strut(shapes, at(i, high), at(i + 1, high), 0.06, ZINC);
      strut(shapes, at(i, low), at(i + 1, high), 0.05, ZINC);
    }
  }
  const [hub, front] = [tall + 0.25, 0.5];
  shapes.box(0, hub - 0.2, 0, 0.35, 0.4, 0.9, IRON, SURFACE.metal);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const spot = (r: number, turn: number, out: number) => [Math.cos(a + turn) * r, hub + Math.sin(a + turn) * r, front + out] as const;
    shapes.face([spot(0.45, -0.1, 0), spot(1.55, -0.1, 0), spot(1.55, 0.14, 0.14), spot(0.45, 0.14, 0.08)], i % 5 === 2 ? RUST : ZINC, SURFACE.metal);
  }
  shapes.face([[0, hub - 0.05, -0.4], [0, hub - 0.55, -2.5], [0, hub + 0.55, -2.5], [0, hub + 0.05, -0.4]], ZINC, SURFACE.metal);
}

/** From the time when somebody still came out to serve you. */
function fuelPump(shapes: ShapeBuilder): void {
  shapes.box(0, -0.4, 0, 2.6, 0.58, 1.1, CONCRETE, SURFACE.stone);
  shapes.box(0, 0.18, 0, 0.62, 0.22, 0.46, IRON, SURFACE.metal);
  shapes.box(0, 0.4, 0, 0.56, 1.25, 0.4, RED, SURFACE.paint);
  shapes.box(0, 1.65, 0, 0.66, 0.08, 0.5, CREAM, SURFACE.paint);
  shapes.lathe([0, 1.73, 0], [[0.1, 0], [0.24, 0.12], [0.28, 0.28], [0.2, 0.46], [0, 0.54]], 12, WHITE, SURFACE.paint, { soft: true });
  const [front, , back] = wallsOf(0, 0, 0.28, 0.2);
  for (const side of [front, back]) {
    panel(shapes, side, disc(0, 1.35, 0.2, 14), 0.02, WHITE, SURFACE.paint);
    strip(shapes, side, [0, 1.35], [0.09, 1.48], 0.025, 0.03, IRON, SURFACE.paint);
    panel(shapes, side, oblong(0, 0.6, 0.38, 0.42), 0.02, CREAM, SURFACE.paint);
  }
  // The hose hangs from its hook.
  const hose = [[0.31, 1.2], [0.44, 0.7], [0.56, 0.52], [0.66, 0.72], [0.6, 1.3]] as const;
  hose.slice(1).forEach(([x, y], i) => strut(shapes, [hose[i]![0], hose[i]![1], 0], [x, y, 0], 0.06, IRON));
  shapes.lathe([-0.95, 0.18, 0], [[0.27, 0], [0.27, 0.8], [0, 0.8]], 12, RUST, SURFACE.metal);
}

/** Where the pump stands, in the frame of the roadhouse. */
const PUMP = [1.5, 10] as const;

/** Weatherboard under an iron roof, with a verandah, a tank, a wind pump, and fuel. */
export function roadhouse(shapes: ShapeBuilder, tone: number, footing: Footing): void {
  const [length, depth, eaves] = [14, 6.6, 3.1];
  const roof = tone < 0.5 ? SHEET : RUST;
  gabled(shapes, length, depth, eaves, 1.6, BOARDS, SURFACE.wood, roof);
  const front = depth / 2;
  for (const x of [-5.4, -2.6, 2.6, 5.4]) {
    window(shapes, x, 1.05, front, 1, null);
    window(shapes, x, 1.05, -front, -1, null);
  }
  shapes.box(0, 0.4, front + 0.03, 1.1, 2.05, 0.07, GREEN, SURFACE.wood);
  // The verandah, with a bench on it.
  const [out, post] = [2.7, front + 2.5];
  shapes.box(0, -FOUNDATION, front + out / 2, length, FOUNDATION + 0.36, out, TIMBER, SURFACE.wood);
  const [high, low] = [eaves - 0.1, eaves - 0.75];
  const a = length / 2 + 0.3;
  shapes.face([[-a, low, front + out + 0.25], [a, low, front + out + 0.25], [a, high, front - 0.05], [-a, high, front - 0.05]], roof, SURFACE.tiles);
  shapes.box(0, low - 0.16, post, length, 0.16, 0.1, GREEN, SURFACE.paint);
  for (let i = 0; i <= 5; i++) shapes.box((i - 2.5) * ((length - 0.4) / 5), 0.3, post, 0.11, low - 0.4, 0.11, GREEN, SURFACE.paint);
  shapes.box(-3.9, 0.75, front + 0.55, 2, 0.07, 0.45, TIMBER, SURFACE.wood);
  for (const x of [-4.7, -3.1]) shapes.box(x, 0.35, front + 0.55, 0.08, 0.4, 0.4, TIMBER, SURFACE.wood);
  // Rain is kept: there isn't much of it.
  shapes.box(-9.2, footing(-9.2, 0) - 0.3, 0, 3, 0.9, 3, TIMBER, SURFACE.wood);
  shapes.lathe([-9.2, footing(-9.2, 0) + 0.6, 0], [[1.4, 0], [1.4, 2.3], [0, 2.65]], 18, ZINC, SURFACE.metal);
  shapes.within(10.6, footing(10.6, -1.5), -1.5, -0.5, () => windPump(shapes));
  shapes.within(PUMP[0], footing(...PUMP), PUMP[1], 0, () => fuelPump(shapes));
  // For whoever comes along the road, from either side.
  shapes.within(-3.4, footing(-3.4, 10.4), 10.4, Math.PI / 2, () => {
    for (const x of [-1.1, 1.1]) shapes.box(x, -0.5, 0, 0.12, 4.9, 0.12, IRON, SURFACE.metal);
    shapes.box(0, 3, 0, 3, 1.4, 0.1, WHITE, SURFACE.paint);
    const [there, , back] = wallsOf(0, 0, 1.5, 0.05);
    for (const side of [there, back]) write(shapes, side, 'FUEL', 3.3, 0.2, RED);
  });
}

/** Radius of the paved ground at a lighthouse's foot. */
const PLATFORM = 4.6;
export const LIGHTHOUSE_TALL = 22;

/** A white tower with a red band, its lantern, and the keeper's cottage. */
export function lighthouse(shapes: ShapeBuilder): void {
  shapes.within(-4.4, 0, 0, 0, () => {
    shapes.lathe([0, 0, 0], [[PLATFORM + 0.3, -FOUNDATION - 1], [PLATFORM, 0.35], [0, 0.4]], 20, STONE, SURFACE.masonry);
    const radius = (y: number) => 2.05 + 1.05 * (1 - y / 17) ** 1.6;
    const parts = [[0.3, 4, WHITE], [4, 8.5, WHITE], [8.5, 12, RED], [12, 17, WHITE]] as const;
    for (const [low, high, color] of parts) {
      const middle = (low + high) / 2;
      shapes.lathe([0, 0, 0], [low, middle, high].map((y) => [radius(y), y] as const), 24, color, SURFACE.plaster, { soft: true });
    }
    // The gallery, on a collar.
    shapes.lathe([0, 17, 0], [[2.05, -0.9], [2.85, -0.1], [2.85, 0.15], [0, 0.15]], 24, WHITE, SURFACE.paint);
    for (const y of [0.65, 1.15]) shapes.lathe([0, 17 + y, 0], [[2.72, 0], [2.72, 0.07]], 24, IRON, SURFACE.metal);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      shapes.box(Math.cos(a) * 2.72, 17.1, Math.sin(a) * 2.72, 0.06, 1.12, 0.06, IRON, SURFACE.metal);
      if (i % 2 === 0) shapes.box(Math.cos(a) * 1.5, 17.7, Math.sin(a) * 1.5, 0.09, 2.2, 0.09, WHITE, SURFACE.paint);
    }
    // The lamp shows between the panes of the lantern; one can't look through glass here.
    shapes.lathe([0, 17, 0], [[1.6, 0.1], [1.6, 0.75], [1.45, 0.75]], 18, WHITE, SURFACE.paint);
    shapes.lathe([0, 17, 0], [[1.42, 0.75], [1.42, 2.85]], 18, GLASS, SURFACE.glass);
    shapes.lathe([0, 17, 0], [[1.44, 1.35], [1.44, 2.25]], 18, LAMP, SURFACE.glass);
    shapes.lathe([0, 17, 0], [[1.85, 2.8], [1.75, 3], [1.35, 3.6], [0.6, 4.05], [0.22, 4.15], [0.22, 4.4], [0, 4.6]], 18, RED, SURFACE.paint, { soft: true });
    shapes.box(0, 21.4, 0, 0.05, 1.1, 0.05, IRON, SURFACE.metal);
    // A door, and windows up the stairs, let into walls that lean.
    shapes.box(0, 0.35, radius(1) - 0.05, 1.1, 2.1, 0.35, RED, SURFACE.wood);
    for (const y of [5, 9.7, 14]) {
      shapes.box(0, y, radius(y) - 0.06, 0.75, 1.15, 0.24, FRAME, SURFACE.paint);
      shapes.box(0, y + 0.1, radius(y) - 0.02, 0.5, 0.95, 0.22, GLASS, SURFACE.glass);
    }
  });
  shapes.within(5.8, 0, 0.6, 0.12, () => {
    shapes.box(0, -FOUNDATION - 1, 0, 8.2, 1.2, 5.8, STONE, SURFACE.stone);
    gabled(shapes, 8, 5.6, 3, 2, WHITE, SURFACE.plaster, RED);
    for (const x of [-2.4, 2.4]) window(shapes, x, 1.05, 2.8, 1, null);
    for (const x of [-2.4, 0, 2.4]) window(shapes, x, 1.05, -2.8, -1, null);
    shapes.box(0, 0.3, 2.83, 1, 2.05, 0.08, RED, SURFACE.wood);
    shapes.box(2.3, 3.6, -1, 0.7, 2.1, 0.7, STONE, SURFACE.stone);
  });
}
