import type { WorkoutInfo, WorkoutResult, WorkoutSegment, WorkoutState } from '../net/protocol';
import { formatDuration, formatWhole } from './format';

/** How hard a power is, as a share of FTP. The styles have a colour for each. */
export const ZONES = [
  { name: 'Recovery', upTo: 0.55 },
  { name: 'Endurance', upTo: 0.75 },
  { name: 'Tempo', upTo: 0.9 },
  { name: 'Threshold', upTo: 1.05 },
  { name: 'Hard', upTo: 1.2 },
  { name: 'All out', upTo: Infinity },
] as const;

/** Powers are multiplied and divided on their way here: 0.9 may come as 0.9000001. */
const TOLERANCE = 1e-6;

export const zoneOf = (power: number): number =>
  ZONES.findIndex(({ upTo }) => power <= upTo + TOLERANCE);

export const FREE = 'free';

/** One area of the picture of a workout, in a box 1000 wide and 100 high. */
export interface Shape {
  zone: number | typeof FREE;
  path: string;
}

/** The picture is this high at least, and what goes beyond the second is cut off. */
const LOWEST_TOP = 1.2;
const HIGHEST_TOP = 2;
/** Free segments have no power. They get this height, and look different. */
const FREE_POWER = 0.5;

export interface Picture {
  shapes: Shape[];
  /** How high up a share of FTP is, in percent. */
  heightOf: (power: number) => number;
}

interface Stretch {
  seconds: number;
  /** Shares of FTP. `null`: free. */
  start: number | null;
  end: number | null;
}

/**
 * The whole workout from the side, as blocks in the colours of their zones.
 * `highest`: something else that has to fit in, as a share of FTP.
 */
export function pictureOf(stretches: Stretch[], highest = 0): Picture {
  const total = stretches.reduce((sum, { seconds }) => sum + seconds, 0);
  const hardest = Math.max(highest, ...stretches.flatMap(({ start, end }) => [start ?? 0, end ?? 0]));
  const top = Math.min(Math.max(hardest, LOWEST_TOP), HIGHEST_TOP) * 1.04;
  const heightOf = (power: number) => (Math.min(power, top) / top) * 100;
  const y = (power: number) => (100 - heightOf(power)).toFixed(1);
  const shapes: Shape[] = [];
  let at = 0;
  const add = (zone: Shape['zone'], from: number, to: number, start: number, end: number) => {
    const [left, right] = [(from / total) * 1000, (to / total) * 1000].map((v) => v.toFixed(2));
    shapes.push({ zone, path: `M${left} 100V${y(start)}L${right} ${y(end)}V100Z` });
  };
  for (const { seconds, start, end } of stretches) {
    if (start === null || end === null) add(FREE, at, at + seconds, FREE_POWER, FREE_POWER);
    else {
      // A ramp changes colour where it gets into another zone.
      const between = ZONES.map(({ upTo }) => (upTo - start) / (end - start))
        .filter((share) => share > TOLERANCE && share < 1 - TOLERANCE)
        .sort((a, b) => a - b);
      const cuts = [0, ...between, 1];
      for (let i = 1; i < cuts.length; i++) {
        const [a, b] = [cuts[i - 1]!, cuts[i]!];
        const power = (share: number) => start + (end - start) * share;
        const zone = zoneOf(power((a + b) / 2));
        add(zone, at + seconds * a, at + seconds * b, power(a), power(b));
      }
    }
    at += seconds;
  }
  return { shapes, heightOf };
}

export const pictureOfWorkout = ({ segments }: WorkoutInfo): Picture =>
  pictureOf(segments.map(({ duration_s, start, end }) => ({ seconds: duration_s, start, end })));

/** The highest and the average target, as shares of FTP. `null` if it is all free. */
export function effortOf({ segments }: WorkoutInfo): { highest: number; average: number } | null {
  let [seconds, sum, highest] = [0, 0, 0];
  for (const { start, end, duration_s } of segments) {
    if (start === null || end === null) continue;
    seconds += duration_s;
    sum += ((start + end) / 2) * duration_s;
    highest = Math.max(highest, start, end);
  }
  return seconds > 0 ? { highest, average: sum / seconds } : null;
}

/** `45 s`, `2:30 min`, `20 min`. */
export function formatLength(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${formatDuration(seconds)} min`;
}

export function nameOf(segment: WorkoutSegment): string {
  const { kind, start, end, rep, reps } = segment;
  if (kind === 'free' || start === null || end === null) return 'Ride freely';
  if (rep !== null && reps !== null) return `Interval ${rep} of ${reps}`;
  if (kind === 'ramp') return start < end ? 'Building up' : 'Easing off';
  return ZONES[zoneOf(start)]!.name;
}

/** How long a note stays. */
const NOTE_S = 15;
/** How long before the end of a segment it is counted down. */
const COUNT_IN_S = 5;

export interface Now {
  segment: WorkoutSegment;
  name: string;
  targetW: number | null;
  /** The target's share of FTP, as a zone. */
  zone: number | null;
  leftS: number;
  note: string | null;
  next: { segment: WorkoutSegment; targetW: number | null } | null;
  /** 5, 4, 3, 2, 1 before a change; `null` otherwise. */
  countIn: number | null;
  /** 0 to 1. */
  progress: number;
}

/** What to show of a workout under way. `null` if there is none, or not one we know. */
export function nowIn(workouts: WorkoutInfo[] | null, state: WorkoutState | null): Now | null {
  if (state?.state !== 'running') return null;
  const workout = workouts?.find(({ id }) => id === state.workout_id);
  const segment = workout?.segments[state.segment ?? -1];
  if (!workout || !segment) return null;
  const leftS = state.segment_left_s ?? 0;
  const passedS = segment.duration_s - leftS;
  const note = segment.notes.findLast(({ at_s }) => at_s <= passedS && passedS < at_s + NOTE_S);
  const next = workout.segments[state.segment! + 1];
  return {
    segment,
    name: nameOf(segment),
    targetW: state.target_w,
    zone: state.target_w === null || !state.ftp_w ? null : zoneOf(state.target_w / state.ftp_w),
    leftS,
    note: note?.text ?? null,
    next: next ? { segment: next, targetW: state.next_target_w } : null,
    countIn: leftS <= COUNT_IN_S && leftS < segment.duration_s ? leftS : null,
    progress: 1 - (state.workout_left_s ?? 0) / workout.duration_s,
  };
}

/** How it went, in a sentence. */
export function outcomeOf({ completed, skipped, held_pct }: WorkoutResult): string {
  const parts = [completed ? (skipped > 0 ? 'Reached the end' : 'Ridden to the end') : 'Not ridden to the end'];
  if (skipped > 0) parts.push(`${skipped} ${skipped === 1 ? 'part' : 'parts'} skipped`);
  if (held_pct !== null) parts.push(`on target ${formatWhole(held_pct)} % of the time`);
  return `${parts.join(', ')}.`;
}

/**
 * What a test says about the FTP. Only the rider knows whether they could have gone on.
 * `name`: whose ride it was, if that is known. Someone else may be reading.
 */
export function suggestionOf(suggestedW: number, currentW: number, name?: string): string {
  const whose = name === undefined ? 'your' : `${name}’s`;
  if (suggestedW === currentW) {
    return `${name === undefined ? 'Your' : whose} FTP is set to ${suggestedW} W, as this test says.`;
  }
  if (suggestedW > currentW) return `This test puts ${whose} FTP at ${suggestedW} W. It is set to ${currentW} W.`;
  const [gaveOut, couldGoOn, set] =
    name === undefined
      ? ["you stopped because you couldn't go on", 'you could have', 'you have now']
      : [`this was as far as ${name} could go`, `${name} could have gone on`, 'set now'];
  return (
    `If ${gaveOut}, ${whose} FTP is about ${suggestedW} W. ` +
    `If ${couldGoOn}, that is too low: keep the ${currentW} W ${set}.`
  );
}

/** As the bridge judges it. */
export type Hold = 'on' | 'below' | 'above';

export function judge(powerW: number, targetW: number): Hold {
  const off = powerW - targetW;
  if (Math.abs(off) <= Math.max(targetW * 0.05, 10)) return 'on';
  return off < 0 ? 'below' : 'above';
}
