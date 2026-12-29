import type { BestLap, Effort, EffortsState, RouteLoaded, TelemetryState } from '../net/protocol';
import { formatDuration } from './format';

/** From here on to the foot of a climb, one sees what is coming. */
const FORETOLD_M = 300;
/** The bridge says a moment later that one is on it. */
const JUST_BEGUN_M = 40;

/** What there is to say about climbs and laps right now. */
export type EffortNotice =
  | { at: 'foot'; name: string; lengthM: number; averagePct: number; bestS: number | null }
  | { at: 'way'; name: string; timeS: number; note: string; ahead: boolean }
  | { at: 'end'; name: string; timeS: number; note: string; record: boolean };

/**
 * One thing at a time: the climb one is on, or else what has just ended, or else the climb
 * that is about to begin.
 */
export function noticeOf(
  route: RouteLoaded | null,
  efforts: EffortsState | null,
  telemetry: Pick<
    TelemetryState,
    'route_position_m' | 'session_elapsed_s' | 'session_state'
  > | null,
): EffortNotice | null {
  if (!route || !efforts || !telemetry || telemetry.session_state === 'not_started') return null;
  const { route_position_m: position, session_elapsed_s: elapsed } = telemetry;
  const on = efforts.under_way.findLast(({ kind }) => kind === 'climb');
  if (on && elapsed !== null) {
    return {
      at: 'way',
      name: on.name,
      timeS: Math.max(0, elapsed - on.started_at_s),
      note: on.paused ? 'With a pause, so no record' : gapOf(on.behind_s),
      ahead: !on.paused && on.behind_s !== null && on.behind_s < 0,
    };
  }
  const ended = efforts.finished.at(-1);
  if (ended) {
    const { name, time_s: timeS, is_record: record } = ended;
    return { at: 'end', name, timeS, note: resultOf(ended), record };
  }
  if (position === null) return null;
  const climbs = route.climbs ?? [];
  const next = climbs.findIndex(({ start_m }) => {
    let inM = start_m - position;
    if (route.is_loop && inM < -JUST_BEGUN_M) inM += route.total_distance_m;
    return inM >= -JUST_BEGUN_M && inM <= FORETOLD_M;
  });
  if (next < 0) return null;
  const { name, length_m: lengthM, gain_m } = climbs[next]!;
  const bestS = efforts.climb_bests_s[next] ?? null;
  return { at: 'foot', name, lengthM, averagePct: (gain_m / lengthM) * 100, bestS };
}

function gapOf(behindS: number | null): string {
  if (behindS === null) return '';
  if (behindS === 0) return 'Level with your best';
  return behindS < 0 ? `${inWords(-behindS)} ahead` : `${inWords(behindS)} behind`;
}

/** How it compares with the time to beat back then. */
export function resultOf({ time_s, best_s, counts, is_record }: Effort): string {
  if (!counts) return 'With a pause, so no record';
  if (best_s === null) return is_record ? 'Now the time to beat' : '';
  // Of a ride that wasn't kept.
  if (!is_record && time_s < best_s) return 'Faster than your best, but not kept';
  // As the two times read, or the difference wouldn't be theirs.
  const apart = Math.floor(time_s) - Math.floor(best_s);
  if (is_record) return `New best${apart < 0 ? `, ${inWords(-apart)} faster` : ''}`;
  return apart > 0 ? `${inWords(apart)} off your best` : 'Just off your best';
}

const inWords = (seconds: number): string =>
  seconds < 60 ? `${seconds} s` : `${formatDuration(seconds)} min`;

/** One climb of a ride, or its laps. */
export interface EffortGroup {
  name: string;
  timeS: number;
  /** Which of several it was, how it compares. */
  notes: string[];
  record: boolean;
}

/** For the summary: every climb once, in the order of the road, and the laps, each with its
 * best time in this ride. */
export function groupEfforts(efforts: Effort[]): EffortGroup[] {
  const groups = new Map<string, Effort[]>();
  for (const effort of efforts) {
    const key = effort.kind === 'lap' ? 'lap' : `${effort.start_m}`;
    groups.set(key, [...(groups.get(key) ?? []), effort]);
  }
  const order = (effort: Effort) => (effort.kind === 'lap' ? Infinity : effort.start_m);
  return [...groups.values()]
    .sort(([a], [b]) => (order(a!) === order(b!) ? 0 : order(a!) - order(b!)))
    .map((goes) => {
      const counting = goes.filter(({ counts }) => counts);
      const best = (counting.length > 0 ? counting : goes).reduce((a, b) =>
        b.time_s < a.time_s ? b : a,
      );
      const several = goes.length > 1;
      const result = resultOf({ ...best, best_s: goes[0]!.best_s });
      return {
        name: best.kind === 'lap' && several ? 'Fastest lap' : best.name,
        timeS: best.time_s,
        notes: [several ? `Lap ${best.lap}, the best of ${goes.length}` : '', result].filter(Boolean),
        record: best.is_record,
      };
    });
}

export const bestLapOf = (
  laps: BestLap[] | null,
  routeId: string,
  profileId: string | null | undefined,
): number | null =>
  laps?.find((lap) => lap.route_id === routeId && lap.profile_id === profileId)?.time_s ?? null;
