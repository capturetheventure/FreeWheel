import { Color } from 'three/webgpu';
import { hash2 } from '../noise';
import { SURFACE, type ShapeBuilder, type Surface } from './shapes';
import {
  arch, DARK_TIMBER, DARKNESS, disc, FOUNDATION, FRAME, gabled, GLASS, oblong, PALE_STONE, panel, pyramid, STONE, strip, wallsOf,
  type Footing, type Wall,
} from './walls';

/** Half the length of the nave and of its width; the tower stands at its left end, the choir at its right. */
const NAVE = [5.6, 3.4] as const;
const EAVES = 5;
const TOWER = 1.95;
const TOWER_AT = -NAVE[0] - TOWER + 0.35;
/** Half the churchyard's length and width, and its middle: what is around it is not all church. */
export const CHURCHYARD = [11.6, 8.2] as const;
const YARD_AT = -0.2;

interface Style {
  wall: Color;
  surface: Surface;
  /** Corners, and frames of doors and windows. */
  trim: Color;
  roof: Color;
  /** Of the tower's walls. */
  tall: number;
  top: 'spire' | 'onion' | 'saddle';
}

const STYLES: readonly Style[] = [
  { wall: new Color(0xeee9dc), surface: SURFACE.plaster, trim: PALE_STONE, roof: new Color(0x8c4a33), tall: 12.4, top: 'spire' },
  { wall: new Color(0xe2cc9a), surface: SURFACE.plaster, trim: FRAME, roof: new Color(0x7a4030), tall: 13.2, top: 'onion' },
  { wall: new Color(0xa79d8b), surface: SURFACE.masonry, trim: new Color(0xc4bba9), roof: new Color(0x5b5450), tall: 11.6, top: 'saddle' },
];
const COPPER = new Color(0x6f9a86);
const SLATE = new Color(0x4c4f52);
const GOLD = new Color(0xc79a3e);
const BRONZE = new Color(0x8a6a35);
const CLOCK = new Color(0xf0ecdf);
const INK = new Color(0x22242a);

export const CHURCHES = STYLES.length;

/** A village church in one of three styles, with its yard. */
export function church(shapes: ShapeBuilder, which: number, tone: number, footing: Footing): void {
  const style = STYLES[which % CHURCHES]!;
  const { wall, surface, trim, roof } = style;
  const [a, b] = NAVE;
  gabled(shapes, a * 2, b * 2, EAVES, 4.1, wall, surface, roof);
  const [front, , back] = wallsOf(0, 0, a, b);
  for (const side of [front, back]) {
    for (const u of [-3.1, 0, 3.1]) {
      if (side === front && u < 0) continue; // there is the porch
      archedWindow(shapes, side, u, 1.6, 1, 2.7, trim);
    }
    for (const u of [-4.7, -1.55, 1.55, 4.7]) buttress(shapes, side, u, trim);
  }
  choir(shapes, style);
  shapes.within(-3.1, 0, b + 0.9, Math.PI / 2, () => {
    gabled(shapes, 2.2, 2.5, 2.5, 1.35, wall, surface, roof);
    const [, door] = wallsOf(0, 0, 1.1, 1.25);
    panel(shapes, door, arch(0, 0.1, 1.5, 2.5), 0.03, trim, SURFACE.paint);
    panel(shapes, door, arch(0, 0.1, 1.2, 2.32), 0.05, DARK_TIMBER, SURFACE.wood);
    shapes.box(1.7, -0.6, 0, 1, 0.78, 2, STONE, SURFACE.stone);
  });
  tower(shapes, style, tone);
  churchyard(shapes, tone, footing);
}

function archedWindow(shapes: ShapeBuilder, wall: Wall, u: number, v: number, w: number, h: number, trim: Color): void {
  panel(shapes, wall, arch(u, v - 0.14, w + 0.3, h + 0.29), 0.03, trim, SURFACE.paint);
  panel(shapes, wall, arch(u, v, w, h), 0.05, GLASS, SURFACE.glass);
  strip(shapes, wall, [u, v], [u, v + h], 0.07, 0.07, trim, SURFACE.paint);
  for (const up of [0.33, 0.66]) strip(shapes, wall, [u - w / 2, v + h * up], [u + w / 2, v + h * up], 0.05, 0.07, trim, SURFACE.paint);
}

/** Stands against a wall and slopes up to it. */
function buttress(shapes: ShapeBuilder, wall: Wall, u: number, trim: Color): void {
  const [w, deep, low, high] = [0.3, 0.75, 2.9, 3.9];
  const [l, r] = [u - w, u + w];
  shapes.face([wall(l, -FOUNDATION, deep), wall(r, -FOUNDATION, deep), wall(r, low, deep), wall(l, low, deep)], trim, SURFACE.stone);
  shapes.face([wall(l, low, deep), wall(r, low, deep), wall(r, high, 0), wall(l, high, 0)], trim, SURFACE.stone);
  shapes.face([wall(r, -FOUNDATION, deep), wall(r, -FOUNDATION, 0), wall(r, high, 0), wall(r, low, deep)], trim, SURFACE.stone);
  shapes.face([wall(l, -FOUNDATION, 0), wall(l, -FOUNDATION, deep), wall(l, low, deep), wall(l, high, 0)], trim, SURFACE.stone);
}

/** Half of an octagon at the end of the nave. */
function choir(shapes: ShapeBuilder, { wall, surface, trim, roof }: Style): void {
  const at = (k: number, r: number, y: number) => {
    const a = ((k - 2) * Math.PI) / 4;
    return [NAVE[0] + Math.cos(a) * r, y, Math.sin(a) * r] as const;
  };
  const eaves = EAVES - 0.5;
  for (let k = 0; k < 4; k++) {
    shapes.face([at(k + 1, 2.7, -FOUNDATION), at(k, 2.7, -FOUNDATION), at(k, 2.7, eaves), at(k + 1, 2.7, eaves)], wall, surface);
    shapes.face([at(k + 1, 3.05, eaves - 0.12), at(k, 3.05, eaves - 0.12), [NAVE[0], eaves + 2.7, 0]], roof, SURFACE.tiles);
    if (k === 0 || k === 3) continue;
    // Looks straight out of the middle of its side.
    const a = ((k - 1.5) * Math.PI) / 4;
    const r = 2.7 * Math.cos(Math.PI / 8);
    const side: Wall = (u, v, out) =>
      [NAVE[0] + Math.cos(a) * (r + out) + Math.sin(a) * u, v, Math.sin(a) * (r + out) - Math.cos(a) * u];
    archedWindow(shapes, side, 0, 1.6, 0.8, 2.3, trim);
  }
}

function tower(shapes: ShapeBuilder, style: Style, tone: number): void {
  const { wall, surface, trim, tall, top, roof } = style;
  const x = TOWER_AT;
  const t = TOWER;
  shapes.box(x, -FOUNDATION, 0, t * 2, FOUNDATION + tall, t * 2, wall, surface);
  shapes.box(x, -FOUNDATION, 0, t * 2 + 0.24, FOUNDATION + 0.9, t * 2 + 0.24, trim, SURFACE.stone);
  // Bands of stone between the storeys, and one that carries the roof.
  for (const [y, out] of [[tall - 4.3, 0.1], [tall - 0.25, 0.22]] as const) shapes.box(x, y, 0, (t + out) * 2, 0.26, (t + out) * 2, trim, SURFACE.paint);
  const walls = wallsOf(x, 0, t, t);
  // Half past something, as churches agree.
  const hour = tone * 12;
  for (const [i, side] of walls.entries()) {
    if (surface === SURFACE.plaster) for (const u of [-1, 1]) panel(shapes, side, oblong(u * (t - 0.2), 0.9, 0.4, tall - 0.9), 0.02, trim, SURFACE.paint);
    bellOpening(shapes, side, tall - 3.8, trim);
    // The nave's roof is in the way on its side.
    if (i !== 1) clock(shapes, side, tall - 5.5, hour);
  }
  panel(shapes, walls[3], arch(0, 0.1, 1.9, 3), 0.04, trim, SURFACE.paint);
  panel(shapes, walls[3], arch(0, 0.1, 1.5, 2.8), 0.06, DARK_TIMBER, SURFACE.wood);
  strip(shapes, walls[3], [0, 0.1], [0, 2.85], 0.06, 0.08, DARKNESS, SURFACE.paint);
  shapes.box(x - t - 0.6, -0.8, 0, 1.2, 0.92, 2.4, STONE, SURFACE.stone);
  if (top === 'spire') {
    pyramid(shapes, x, tall, 0, t + 0.35, 1.3, SLATE, SURFACE.tiles);
    const o = t * 0.86;
    shapes.lathe([x, tall, 0], [[o, 0.45], [0, 8.6]], 8, SLATE, SURFACE.tiles);
    cross(shapes, x, tall + 8.3);
  } else if (top === 'onion') {
    shapes.lathe(
      [x, tall, 0],
      [[2.35, 0], [2.1, 0.35], [1.35, 0.75], [1.3, 1.15], [1.75, 1.75], [1.95, 2.4], [1.72, 3.05], [1.1, 3.7], [0.5, 4.3], [0.22, 5], [0, 6]],
      12, COPPER, SURFACE.metal, { soft: true },
    );
    cross(shapes, x, tall + 5.8);
  } else {
    // A roof like that of a house, across the nave's.
    shapes.within(x, tall - 0.42, 0, Math.PI / 2, () => {
      const r = t + 0.1;
      for (const s of [1, -1] as const) {
        shapes.face([[-r * s, 0.4, r], [r * s, 0.4, r], [r * s, 3.6, 0], [-r * s, 3.6, 0]].map(([p, y, q]) => [p!, y!, q! * s] as const), roof, SURFACE.tiles);
      }
      const [, right, , left] = wallsOf(0, 0, t, t);
      for (const end of [right, left]) panel(shapes, end, [[-t, 0.4], [t, 0.4], [0, 3.45]], 0, wall, surface);
    });
    weathercock(shapes, x, tall + 3.1);
  }
}

/** An arch under the roof with a bell in it. */
function bellOpening(shapes: ShapeBuilder, wall: Wall, v: number, trim: Color): void {
  panel(shapes, wall, arch(0, v, 1.7, 2.75), 0.03, trim, SURFACE.paint);
  panel(shapes, wall, arch(0, v + 0.12, 1.35, 2.45), 0.05, DARKNESS, SURFACE.paint);
  panel(shapes, wall, [[-0.5, v + 0.62], [0.5, v + 0.62], [0.3, v + 0.95], [0.24, v + 1.45], [-0.24, v + 1.45], [-0.3, v + 0.95]], 0.07, BRONZE, SURFACE.metal);
  strip(shapes, wall, [-0.66, v + 1.55], [0.66, v + 1.55], 0.16, 0.08, DARK_TIMBER, SURFACE.wood);
}

function clock(shapes: ShapeBuilder, wall: Wall, v: number, hour: number): void {
  panel(shapes, wall, disc(0, v, 0.86, 16), 0.04, GOLD, SURFACE.paint);
  panel(shapes, wall, disc(0, v, 0.76, 16), 0.055, CLOCK, SURFACE.paint);
  const hand = (turn: number, from: number, to: number, width: number) => {
    const [s, c] = [Math.sin(turn * Math.PI * 2), Math.cos(turn * Math.PI * 2)];
    strip(shapes, wall, [s * from, v + c * from], [s * to, v + c * to], width, 0.07, INK, SURFACE.paint);
  };
  for (let i = 0; i < 12; i += 1) hand(i / 12, i % 3 === 0 ? 0.52 : 0.62, 0.72, 0.06);
  hand(hour / 12, -0.08, 0.4, 0.1);
  hand(hour % 1, -0.1, 0.62, 0.065);
}

function cross(shapes: ShapeBuilder, x: number, y: number): void {
  shapes.lathe([x, y, 0], [[0, 0], [0.2, 0.2], [0, 0.4]], 6, GOLD, SURFACE.metal, { soft: true });
  shapes.box(x, y + 0.3, 0, 0.09, 1.5, 0.09, GOLD, SURFACE.metal);
  shapes.box(x, y + 1.15, 0, 0.09, 0.09, 0.8, GOLD, SURFACE.metal);
}

function weathercock(shapes: ShapeBuilder, x: number, y: number): void {
  shapes.box(x, y, 0, 0.07, 1.5, 0.07, INK, SURFACE.metal);
  shapes.lathe([x, y + 0.55, 0], [[0, 0], [0.16, 0.16], [0, 0.32]], 6, GOLD, SURFACE.metal, { soft: true });
  const flat = (points: readonly (readonly [number, number])[]) => shapes.face(points.map(([z, up]) => [x, y + 1.4 + up, z] as const), GOLD, SURFACE.metal);
  flat([[-0.3, 0.1], [0.15, 0], [0.42, 0.3], [0.38, 0.62], [0.2, 0.42], [-0.15, 0.36]]);
  flat([[-0.15, 0.36], [-0.3, 0.1], [-0.72, 0.4], [-0.62, 0.78], [-0.36, 0.7]]);
  flat([[0.38, 0.62], [0.42, 0.46], [0.6, 0.5]]);
}

/** A low wall round the church with a gate before the tower, and some old graves. */
function churchyard(shapes: ShapeBuilder, tone: number, footing: Footing): void {
  const [a, b] = CHURCHYARD;
  const m = YARD_AT;
  const gate = 1.5;
  const lines = [
    [[m - a, gate], [m - a, b]], [[m - a, b], [m + a, b]], [[m + a, b], [m + a, -b]], [[m + a, -b], [m - a, -b]], [[m - a, -b], [m - a, -gate]],
  ] as const;
  for (const [from, to] of lines) {
    const pieces = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 2.4));
    for (let i = 0; i < pieces; i++) {
      const at = (t: number) => [from[0] + ((to[0] - from[0]) * t) / pieces, from[1] + ((to[1] - from[1]) * t) / pieces] as const;
      const [p, q] = [at(i), at(i + 1)];
      const turn = Math.atan2(q[1] - p[1], q[0] - p[0]);
      const y = [footing(...p), footing(...q)] as const;
      const half = Math.hypot(q[0] - p[0], q[1] - p[1]) / 2;
      shapes.within((p[0] + q[0]) / 2, 0, (p[1] + q[1]) / 2, turn, () => slopingWall(shapes, half + 0.02, y[0], y[1]));
    }
  }
  for (const z of [-gate, gate]) {
    const y = footing(m - a, z);
    shapes.box(m - a, y - 0.5, z, 0.6, 2.1, 0.6, PALE_STONE, SURFACE.masonry);
    pyramid(shapes, m - a, y + 1.6, z, 0.38, 0.35, PALE_STONE, SURFACE.paint);
  }
  for (let i = 0; i < 9; i++) {
    const dice = (salt: number) => hash2(i, Math.floor(tone * 4096), 640 + salt);
    if (dice(0) < 0.2) continue;
    const [x, z] = [-0.6 + (i % 5) * 1.9 + dice(1) * 0.3, i < 5 ? 5.4 : 7];
    shapes.within(x, footing(x, z), z, (dice(2) - 0.5) * 0.2, () => {
      const tall = 0.7 + 0.5 * dice(3);
      if (dice(4) < 0.35) {
        shapes.box(0, -0.2, 0, 0.12, tall + 0.4, 0.1, STONE, SURFACE.stone);
        shapes.box(0, tall * 0.72, 0, 0.6, 0.12, 0.1, STONE, SURFACE.stone);
      } else shapes.box(0, -0.2, 0, 0.6, tall + 0.1, 0.13, dice(5) < 0.5 ? STONE : PALE_STONE, SURFACE.stone);
    });
  }
}

/** A piece of wall along x whose foot and top follow the ground, with a coping. */
function slopingWall(shapes: ShapeBuilder, half: number, left: number, right: number): void {
  const layer = (d: number, low: number, high: number, color: Color, surface: Surface) => {
    for (const s of [1, -1] as const) {
      const [l, r] = s === 1 ? [left, right] : [right, left];
      shapes.face([[-half * s, l + low, d * s], [half * s, r + low, d * s], [half * s, r + high, d * s], [-half * s, l + high, d * s]], color, surface);
    }
    shapes.face([[-half, left + high, d], [half, right + high, d], [half, right + high, -d], [-half, left + high, -d]], color, surface);
  };
  layer(0.2, -0.5, 0.85, STONE, SURFACE.masonry);
  layer(0.28, 0.85, 0.97, PALE_STONE, SURFACE.stone);
}
