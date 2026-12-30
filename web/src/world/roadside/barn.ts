import { Color } from 'three/webgpu';
import { SURFACE, type ShapeBuilder } from './shapes';
import { DARK_TIMBER, DARKNESS, FOUNDATION, gabled, oblong, panel, STONE, strip, TIMBER, wallsOf, type Wall } from './walls';

const PLASTER = [0xe4d8bf, 0xd8c39c, 0xece5d6].map((c) => new Color(c));
const BOARDS = [0x7b6247, 0x6b4a38, 0x8d8273, 0x7c3f2e].map((c) => new Color(c));
const BEAMS = [0x453427, 0x5a3b28].map((c) => new Color(c));
const HAY = new Color(0xb79c58);
const SHEET = new Color(0x7d6f66);

/** No two barns are the same size: everything about one follows from its `tone`, 0 to 1. */
export function barnShape(tone: number) {
  const of = (n: number) => (tone * n) % 1;
  return {
    length: 11.5 + 5.5 * of(7),
    depth: 7.8 + 2.4 * of(13),
    eaves: 3.7 + 1 * of(29),
    /** Which side the lean-to is on. */
    shed: of(31) < 0.5 ? -1 : 1,
    timbered: of(17) < 0.55,
  } as const;
}

/** How far a lean-to stands out. */
export const SHED = 3;

export function barn(shapes: ShapeBuilder, roof: Color, tone: number): void {
  const { length, depth, eaves, shed, timbered } = barnShape(tone);
  const of = <T>(list: readonly T[], n: number): T => list[Math.floor(tone * n) % list.length]!;
  const rise = depth * 0.4;
  const wall = timbered ? of(PLASTER, 211) : of(BOARDS, 211);
  const beam = timbered ? of(BEAMS, 307) : wall.clone().multiplyScalar(0.62);
  gabled(shapes, length, depth, eaves, rise, wall, timbered ? SURFACE.plaster : SURFACE.wood, roof);
  // Stone up to hip height.
  shapes.box(0, 0, 0, length + 0.1, 0.95, depth + 0.1, STONE, SURFACE.masonry);
  const [a, b] = [length / 2, depth / 2];
  const walls = wallsOf(0, 0, a, b);
  const [front, right, back, left] = walls;
  const door = { u: length * 0.12, w: 3.6, h: Math.min(3.3, eaves - 0.35) };
  for (const side of [front, back]) frameSide(shapes, side, a, eaves, beam, side === front ? door : null);
  for (const side of [right, left]) frameGable(shapes, side, b, eaves, rise, beam, side === right);
  bigDoor(shapes, front, b, door);
  loft(shapes, right, a, eaves);
  // Of the back wall, or of the end without the hayloft.
  if (shed > 0) leanTo(shapes, back, length * 0.72, eaves * 0.8, roof);
  else leanTo(shapes, left, depth * 0.86, eaves * 0.8, roof);
}

const OUT = 0.05;

/** Posts, rails and braces of a long wall. */
function frameSide(shapes: ShapeBuilder, wall: Wall, half: number, eaves: number, beam: Color, door: { u: number; w: number; h: number } | null): void {
  const bays = Math.round(half / 1.35);
  const low = 0.95;
  const middle = low + (eaves - low) * 0.52;
  const free = (u: number) => !door || Math.abs(u - door.u) > door.w / 2 + 0.05;
  const at = (i: number) => -half + 0.11 + ((half * 2 - 0.22) * i) / bays;
  for (let i = 0; i <= bays; i++) if (free(at(i))) strip(shapes, wall, [at(i), low], [at(i), eaves - 0.15], 0.2, OUT, beam, SURFACE.wood);
  for (const v of [low + 0.1, eaves - 0.3]) strip(shapes, wall, [-half, v], [half, v], 0.2, OUT + 0.01, beam, SURFACE.wood);
  for (let i = 0; i < bays; i++) {
    const [u, next] = [at(i), at(i + 1)];
    if (!free(u) || !free(next) || !free((u + next) / 2)) continue;
    strip(shapes, wall, [u, middle], [next, middle], 0.16, OUT, beam, SURFACE.wood);
    if (i === 0) strip(shapes, wall, [u, eaves - 0.3], [next, low + 0.1], 0.16, OUT, beam, SURFACE.wood);
    if (i === bays - 1) strip(shapes, wall, [u, low + 0.1], [next, eaves - 0.3], 0.16, OUT, beam, SURFACE.wood);
  }
}

function frameGable(shapes: ShapeBuilder, wall: Wall, half: number, eaves: number, rise: number, beam: Color, open: boolean): void {
  const roofAt = (u: number) => eaves + rise * (1 - Math.abs(u) / half) - 0.12;
  for (const v of [1.05, eaves - 0.1]) strip(shapes, wall, [-half, v], [half, v], 0.2, OUT + 0.01, beam, SURFACE.wood);
  for (const u of [-half + 0.1, -half / 2, half / 2, half - 0.1]) strip(shapes, wall, [u, 0.95], [u, roofAt(u)], 0.2, OUT, beam, SURFACE.wood);
  if (!open) strip(shapes, wall, [0, 0.95], [0, roofAt(0)], 0.2, OUT, beam, SURFACE.wood);
  const tie = eaves + rise * 0.5;
  strip(shapes, wall, [-half / 2, tie], [half / 2, tie], 0.18, OUT, beam, SURFACE.wood);
  for (const s of [-1, 1]) strip(shapes, wall, [s * half * 0.5, 1.05], [s * (half - 0.1), eaves - 0.2], 0.16, OUT, beam, SURFACE.wood);
}

/** Two wings: one shut, the other ajar with nothing but dark behind it. */
function bigDoor(shapes: ShapeBuilder, wall: Wall, z: number, { u, w, h }: { u: number; w: number; h: number }): void {
  panel(shapes, wall, oblong(u, 0.05, w + 0.3, h + 0.15), 0.07, DARK_TIMBER, SURFACE.wood);
  panel(shapes, wall, oblong(u, 0.05, w, h), 0.085, DARKNESS, SURFACE.paint);
  const wing = () => {
    shapes.box(w / 4, 0.1, 0, w / 2 - 0.03, h - 0.08, 0.07, TIMBER, SURFACE.wood);
    const [face] = wallsOf(w / 4, 0, 0, 0.035);
    for (const v of [0.45, h - 0.4]) strip(shapes, face, [-w / 4, v], [w / 4 - 0.03, v], 0.2, 0.02, DARK_TIMBER, SURFACE.wood);
    strip(shapes, face, [-w / 4 + 0.1, 0.5], [w / 4 - 0.1, h - 0.45], 0.16, 0.015, DARK_TIMBER, SURFACE.wood);
  };
  shapes.within(u - w / 2, 0, z + 0.13, 0, wing);
  // Hung on the other side, so it is the same wing seen from behind.
  shapes.within(u + w / 2, 0, z + 0.13, Math.PI - 1.15, wing);
}

/** Where the hay goes in: an opening in the gable with some of it looking out, and a beam with a hoist. */
function loft(shapes: ShapeBuilder, wall: Wall, x: number, eaves: number): void {
  const v = eaves - 0.55;
  panel(shapes, wall, oblong(0, v - 0.12, 2, 2.05), 0.07, DARK_TIMBER, SURFACE.wood);
  panel(shapes, wall, oblong(0, v, 1.7, 1.8), 0.085, DARKNESS, SURFACE.paint);
  shapes.box(x + 0.12, v, 0, 0.35, 0.62, 1.5, HAY, SURFACE.straw);
  shapes.box(x + 0.1, v + 0.5, -0.25, 0.25, 0.42, 0.8, HAY, SURFACE.straw);
  shapes.box(x + 0.75, v + 2.15, 0, 1.5, 0.18, 0.16, DARK_TIMBER, SURFACE.wood);
  shapes.box(x + 1.3, v + 0.9, 0, 0.03, 1.25, 0.03, DARK_TIMBER, SURFACE.paint);
}

/** An open shed under a roof of its own that leans on a wall, with hay bales and wood in it. */
function leanTo(shapes: ShapeBuilder, wall: Wall, wide: number, high: number, roof: Color): void {
  const h = wide / 2;
  const low = 2.15;
  const over = SHED + 0.35;
  const drop = (high - low) / SHED;
  const at = (u: number, out: number, up = 0) => wall(u, high - drop * out + up, out);
  shapes.face([at(-h - 0.3, over, 0.12), at(h + 0.3, over, 0.12), at(h + 0.3, 0, 0.12), at(-h - 0.3, 0, 0.12)], roof, SURFACE.tiles);
  shapes.face([at(h + 0.3, over), at(-h - 0.3, over), at(-h - 0.3, 0), at(h + 0.3, 0)], DARK_TIMBER, SURFACE.wood);
  shapes.face([at(-h - 0.3, over), at(h + 0.3, over), at(h + 0.3, over, 0.12), at(-h - 0.3, over, 0.12)], DARK_TIMBER, SURFACE.wood);
  const posts = Math.max(2, Math.round(wide / 3.2));
  for (let i = 0; i <= posts; i++) {
    const u = -h + (wide * i) / posts;
    const [x, , z] = wall(u, 0, SHED);
    shapes.box(x, -FOUNDATION, z, 0.2, FOUNDATION + low, 0.2, DARK_TIMBER, SURFACE.wood);
  }
  // One end is boarded up.
  shapes.face([wall(h, 0, 0), wall(h, 0, SHED), wall(h, low, SHED), wall(h, high, 0)], SHEET, SURFACE.wood);
  for (const [u, up] of [[-0.3, 0], [0.12, 0], [-0.1, 0.72]] as const) {
    const [x, y, z] = wall(u * wide, up, 1.1);
    shapes.box(x, y - 0.1, z, 1.5, 0.8, 1.3, HAY, SURFACE.straw);
  }
}
