import type { RouteLoaded } from '../net/protocol';
import { Route } from '../route/route';

/** How much road the picture shows, before and behind the rider. */
export const VIEW_AHEAD_M = 2000;
export const VIEW_BEHIND_M = 200;
const VIEW_M = VIEW_AHEAD_M + VIEW_BEHIND_M;

const CELL_M = 25;
/** The least height the picture spans, so gentle road looks gentle. */
const MIN_RELIEF_M = 40;
/** Of the height, below the lowest point. */
const FOOT = 0.14;
/** Of the height, kept clear above the highest point, for the rider's marker. */
const HEADROOM = 0.12;

/** Gradients are averaged over this far each way: GPS heights are noisy. */
const SMOOTH_CELLS = 2;
/** From here on a road is a climb or a descent, in percent. */
const SLOPE_PCT = 2;
/** Two climbs with less than this between them are one. */
const JOIN_M = 200;
/** Anything shorter isn't worth announcing. */
const MIN_STRETCH_M = 150;
/** This close to the top, what comes after it matters more, if anything does. */
const NEARLY_OVER_M = 40;

/** How steep, as a shade: flat or downhill, a drag, a climb, a wall. */
export const SHADE_FROM_PCT = [SLOPE_PCT, 5, 8] as const;

export interface Cue {
  kind: 'climb' | 'descent' | 'flat';
  /** Metres until it starts; 0 if the rider is on it. */
  inM: number;
  /** Metres from there, or from the rider, to its end. */
  lengthM: number;
  /** Average over `lengthM`. */
  gradientPct: number;
}

export interface View {
  /** SVG paths in a 1000 x 100 box, one per shade, closed along the bottom. */
  shades: string[];
  /** The road's surface alone. */
  line: string;
  /** The rider, as fractions from the left and from the bottom. */
  rider: { x: number; y: number };
  /** The ghost, if it is in sight. */
  ghost: { x: number; y: number } | null;
  /** Where a route that isn't a loop ends, if in sight. */
  finishX: number | null;
}

export interface RoadAhead {
  /** `ghostAheadM`: how far ahead of the rider the ghost is, below 0 behind. */
  view(positionM: number, ghostAheadM?: number | null): View;
  /** The climb or descent the rider is on, or else the next one. */
  cue(positionM: number): Cue;
  /** To the end of the route, or of the lap. */
  leftM(positionM: number): number;
}

interface Stretch {
  kind: 'climb' | 'descent';
  startM: number;
  endM: number;
  /** One of the bridge's, which are timed to the very top. */
  named?: boolean;
}

export function createRoadAhead(data: RouteLoaded): RoadAhead {
  const route = new Route(data);
  const { length, isLoop } = route;
  const cells = Math.max(1, Math.round(length / CELL_M));
  const cell = length / cells;
  const heights = Float64Array.from({ length: cells + 1 }, (_, i) => route.sample(i * cell).elevation);
  const cellAt = (i: number) => (isLoop ? ((i % cells) + cells) % cells : clamp(i, 0, cells));
  /** At a multiple of `cell`, on any lap. */
  const height = (i: number) => heights[cellAt(i)]!;
  const steepness = (i: number) => {
    const from = isLoop ? i - SMOOTH_CELLS : Math.max(0, i - SMOOTH_CELLS);
    const to = isLoop ? i + 1 + SMOOTH_CELLS : Math.min(cells, i + 1 + SMOOTH_CELLS);
    return ((height(to) - height(from)) / ((to - from) * cell)) * 100;
  };
  const steep = Float64Array.from({ length: cells }, (_, i) => steepness(i));

  // A loop is laid out three times, so that a climb over the start line is one
  // climb, seen from the lap in the middle.
  const laps = isLoop ? 3 : 1;
  const named = Array.from({ length: laps }, (_, lap) =>
    (data.climbs ?? []).map(({ start_m, length_m }): Stretch => {
      const startM = start_m + lap * length;
      return { kind: 'climb', startM, endM: startM + length_m, named: true };
    }),
  ).flat();
  const stretches = withNamed(
    named,
    findStretches(
      Array.from({ length: cells * laps }, (_, i) => steep[i % cells]!),
      cell,
    ),
  );
  const lapStart = isLoop ? length : 0;

  const elevation = (metres: number) => {
    const i = Math.floor(metres / cell);
    return height(i) + (height(i + 1) - height(i)) * (metres / cell - i);
  };

  return {
    leftM: (positionM) => length - route.wrap(positionM),

    cue(positionM) {
      const at = route.wrap(positionM) + lapStart;
      const isLast = (s: Stretch) => !isLoop && s.endM >= length - NEARLY_OVER_M;
      const next = stretches.find((s) => s.endM - at > (s.named || isLast(s) ? 0 : NEARLY_OVER_M));
      if (!next) return { kind: 'flat', inM: 0, lengthM: length * laps - at, gradientPct: 0 };
      const from = Math.max(next.startM, at);
      const lengthM = next.endM - from;
      return {
        kind: next.kind,
        inM: from - at,
        lengthM,
        gradientPct: ((elevation(next.endM) - elevation(from)) / lengthM) * 100,
      };
    },

    view(positionM, ghostAheadM = null) {
      const at = route.wrap(positionM);
      const from = isLoop ? at - VIEW_BEHIND_M : Math.max(0, at - VIEW_BEHIND_M);
      const left = at - VIEW_BEHIND_M;
      const to = isLoop ? left + VIEW_M : Math.min(length, left + VIEW_M);

      // The ends are cut exactly, so nothing jumps when a cell comes into view.
      const samples = [{ m: from, h: elevation(from) }];
      for (let i = Math.floor(from / cell) + 1; i * cell < to; i++) {
        samples.push({ m: i * cell, h: height(i) });
      }
      samples.push({ m: to, h: elevation(to) });

      let low = Infinity;
      let high = -Infinity;
      for (const { h } of samples) {
        low = Math.min(low, h);
        high = Math.max(high, h);
      }
      const relief = Math.max(high - low, MIN_RELIEF_M);
      const x = (m: number) => (m - left) / VIEW_M;
      const y = (h: number) => FOOT + ((h - low) / relief) * (1 - FOOT - HEADROOM);
      const point = ({ m, h }: { m: number; h: number }) =>
        `${(x(m) * 1000).toFixed(1)} ${((1 - y(h)) * 100).toFixed(1)}`;

      const shades = ['', '', '', ''];
      let start = 0;
      const shadeOf = (k: number) =>
        shade(steep[Math.min(cellAt(Math.floor((samples[k]!.m + samples[k + 1]!.m) / 2 / cell)), cells - 1)]!);
      for (let k = 1; k < samples.length; k++) {
        const same = k < samples.length - 1 && shadeOf(k) === shadeOf(start);
        if (same) continue;
        const run = samples.slice(start, k + 1);
        const [a, b] = [x(run[0]!.m) * 1000, x(run.at(-1)!.m) * 1000];
        shades[shadeOf(start)] +=
          `M${a.toFixed(1)} 100L${run.map(point).join('L')}L${b.toFixed(1)} 100Z`;
        start = k;
      }
      const ghostAt = ghostAheadM === null ? null : at + ghostAheadM;
      const seen = ghostAt !== null && ghostAt >= from && ghostAt <= to;
      return {
        shades,
        line: `M${samples.map(point).join('L')}`,
        rider: { x: x(at), y: y(elevation(at)) },
        ghost: seen ? { x: x(ghostAt), y: y(elevation(ghostAt)) } : null,
        finishX: !isLoop && length <= left + VIEW_M ? x(length) : null,
      };
    },
  };
}

function shade(gradientPct: number): number {
  return SHADE_FROM_PCT.filter((from) => gradientPct >= from).length;
}

function findStretches(steep: number[], cell: number): Stretch[] {
  const found: Stretch[] = [];
  steep.forEach((pct, i) => {
    if (Math.abs(pct) < SLOPE_PCT) return;
    const kind = pct > 0 ? 'climb' : 'descent';
    const last = found.at(-1);
    if (last?.kind === kind && i * cell - last.endM <= JOIN_M) last.endM = (i + 1) * cell;
    else found.push({ kind, startM: i * cell, endM: (i + 1) * cell });
  });
  return found.filter((s) => s.endM - s.startM >= MIN_STRETCH_M);
}

/**
 * The bridge's climbs in place of our own, so that what is announced is what gets timed. Ours
 * go where they overlap; a descent gives way.
 */
function withNamed(named: Stretch[], own: Stretch[]): Stretch[] {
  if (named.length === 0) return own;
  const kept = own.flatMap((stretch) => {
    const { kind, startM, endM } = stretch;
    const over = named.filter((climb) => climb.startM < endM && climb.endM > startM);
    if (over.length === 0) return [stretch];
    if (kind === 'climb') return [];
    const left = { ...stretch };
    for (const climb of over) {
      if (climb.startM <= left.startM) left.startM = climb.endM;
      else left.endM = Math.min(left.endM, climb.startM);
    }
    return left.endM - left.startM >= MIN_STRETCH_M ? [left] : [];
  });
  return [...named, ...kept].sort((a, b) => a.startM - b.startM);
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
