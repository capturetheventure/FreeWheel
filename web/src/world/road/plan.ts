import type { RoadStyle } from '../biomes/biome';
import { clamp, randomStream } from '../noise';

/**
 * What has happened to the road over the years, metre by metre: when each
 * stretch was last resurfaced, where it was dug up and patched. The shader
 * reads it from a table with one entry per cell and lane.
 */

/** Length of one cell. */
export const CELL = 12;
/** Cells in one stretch of chip seal. */
export const CHIPPED_CELLS = Math.round(1100 / CELL);

/** Whether a cell lies in a stretch sealed with local stone, as the shader colours it. */
export function isChipped(cell: number, { earth }: RoadStyle): boolean {
  if (!earth) return false;
  const pit = Math.sin(Math.floor(cell / CHIPPED_CELLS) * 12.99 + 4.1) * 437.58;
  return pit - Math.floor(pit) <= earth.chipped;
}

export type Repair = 'none' | 'patch' | 'cover';
export const REPAIRS: readonly Repair[] = ['none', 'patch', 'cover'];

export interface LaneCell {
  repair: Repair;
  /** The repair's extent: metres into the cell, and metres from the centre line. */
  from: number;
  to: number;
  inner: number;
  outer: number;
  /** -1 a dark, fresh patch, 1 one bleached paler than the road. */
  tone: number;
}

export interface Cell {
  /** 0 laid this year, 1 due for replacement. The same along a whole section. */
  age: number;
  /** Any number in [0, 1), different per section: keeps textures from lining up. */
  shift: number;
  /** A new section begins at this cell. */
  seam: boolean;
  /** Cracks were filled with tar when they were last looked after. */
  sealed: boolean;
  /** Lines painted along the middle and along the edges. */
  centreLine: boolean;
  edgeLine: boolean;
  /** Left of the centre line, then right. */
  lanes: readonly [LaneCell, LaneCell];
}

const NOTHING: LaneCell = { repair: 'none', from: 0, to: 0, inner: 0, outer: 0, tone: 0 };
/** Patches keep this far from the cell's ends, where the next cell takes over. */
const MARGIN = 0.25;
const COVER_RADIUS = 0.31;

type Upkeep = Pick<RoadStyle, 'halfWidth' | 'wear' | 'patches' | 'centreLine' | 'edgeLine'>;

export function planRoad(cells: number, style: Upkeep, seed = 1): Cell[] {
  const random = randomStream(seed * 7919);
  // Its own numbers: how a road is painted doesn't change where it cracks.
  const paint = randomStream(seed * 104_729);
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const plan: Cell[] = [];
  let age = 0.5;
  while (plan.length < cells) {
    // Always clearly newer or older than the section before, or the seam makes no sense.
    age = clamp((age + between(0.28, 0.72)) % 1, 0.06, 0.86);
    const length = Math.round(between(5, 16)); // 60 to 190 m
    const shift = random();
    const sealed = random() < 0.55;
    const centreLine = paint() < style.centreLine;
    const edgeLine = paint() < style.edgeLine;
    const shown = { age: clamp(age * style.wear, 0, 1), shift, sealed, centreLine, edgeLine };
    for (let i = 0; i < length && plan.length < cells; i++) {
      plan.push({ ...shown, seam: i === 0, lanes: repairs(age, style, random, between) });
    }
  }
  return plan;
}

function repairs(
  age: number,
  { halfWidth, patches }: Upkeep,
  random: () => number,
  between: (lo: number, hi: number) => number,
): [LaneCell, LaneCell] {
  const lanes: [LaneCell, LaneCell] = [NOTHING, NOTHING];
  // Dug up from side to side, for a pipe.
  if (random() < 0.05 * (0.4 + age) * patches) {
    const from = between(1, CELL - 3);
    const trench = { from, to: from + between(0.7, 1.4), inner: -1, outer: 9, tone: between(-1, 0.3) };
    return [{ repair: 'patch', ...trench }, { repair: 'patch', ...trench }];
  }
  for (const lane of [0, 1] as const) {
    const dice = random();
    if (dice < Math.min((0.05 + 0.26 * age) * patches, 0.9)) {
      const narrow = random() < 0.3;
      const length = narrow ? between(5, CELL - 2 * MARGIN) : between(0.9, 6);
      const width = narrow ? between(0.45, 0.8) : between(0.8, halfWidth - 0.7);
      const from = between(MARGIN, CELL - MARGIN - length);
      const inner = between(0.15, halfWidth - 0.4 - width);
      lanes[lane] = { repair: 'patch', from, to: from + length, inner, outer: inner + width, tone: between(-1, 0.8) };
    } else if (dice > 0.985) {
      // Beside the line people ride, not on it.
      const at = between(1, CELL - 1);
      const across = random() < 0.6 ? between(0.75, 0.95) : between(halfWidth - 0.85, halfWidth - 0.7);
      lanes[lane] = {
        repair: 'cover',
        from: at - COVER_RADIUS, to: at + COVER_RADIUS,
        inner: across - COVER_RADIUS, outer: across + COVER_RADIUS,
        tone: 0,
      };
    }
  }
  return lanes;
}

/** Lanes per row of the table. Each takes two texels. */
export const PLAN_LANES = 128;

/**
 * The plan as RGBA texels. Two per lane: from, to, inner, outer; then age, shift,
 * the kind of repair with its tone, and a sum: 1 for a seam, 2 for sealed cracks,
 * 4 for a line in the middle and 8 for lines at the edges.
 */
export function packPlan(plan: readonly Cell[]): { data: Float32Array; width: number; height: number } {
  const height = Math.max(1, Math.ceil((plan.length * 2) / PLAN_LANES));
  const data = new Float32Array(PLAN_LANES * 2 * height * 4);
  plan.forEach((cell, i) => {
    const flags =
      Number(cell.seam) + 2 * Number(cell.sealed) + 4 * Number(cell.centreLine) + 8 * Number(cell.edgeLine);
    cell.lanes.forEach((lane, side) => {
      const at = (i * 2 + side) * 8;
      data.set([lane.from, lane.to, lane.inner, lane.outer], at);
      const kind = REPAIRS.indexOf(lane.repair) * 4 + lane.tone;
      data.set([cell.age, cell.shift, kind, flags], at + 4);
    });
  });
  return { data, width: PLAN_LANES * 2, height };
}
