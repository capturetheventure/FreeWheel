import type {
  ClientCommand,
  ServerMessage,
  WorkoutInfo,
  WorkoutResult,
  WorkoutSegment,
  WorkoutState,
} from './protocol';

type Message = Pick<ServerMessage, 'type' | 'data'>;
type Refuse = (message: string) => void;

const DURING_RIDE = "The workout can't change during a ride. Finish the ride first.";
const NOT_A_WORKOUT = "This isn't a .zwo workout file.";
/** The bridge's ramps go in steps as well, though not as evenly. */
const RAMP_STEP_S = 5;
const SETTLE_S = 10;

const segment = (duration_s: number, change: Partial<WorkoutSegment> = {}): WorkoutSegment => ({
  kind: 'steady',
  duration_s,
  start: null,
  end: null,
  cadence_rpm: null,
  notes: [],
  rep: null,
  reps: null,
  ...change,
});
const steady = (seconds: number, power: number, change: Partial<WorkoutSegment> = {}) =>
  segment(seconds, { start: power, end: power, ...change });
const ramp = (seconds: number, start: number, end: number, text?: string) =>
  segment(seconds, { kind: 'ramp', start, end, notes: text ? [{ at_s: 0, text }] : [] });
const free = (seconds: number, text?: string) =>
  segment(seconds, { kind: 'free', notes: text ? [{ at_s: 0, text }] : [] });
const intervals = (reps: number, on: [number, number], off: [number, number]) =>
  Array.from({ length: reps }, (_, i) => [
    steady(...on, { rep: i + 1, reps, cadence_rpm: 95 }),
    steady(...off),
  ]).flat();

function workout(
  id: string,
  name: string,
  description: string | null,
  segments: WorkoutSegment[],
  source: WorkoutInfo['source'] = 'standard',
): WorkoutInfo {
  const duration_s = segments.reduce((sum, s) => sum + s.duration_s, 0);
  return { id, name, description, source, duration_s, segments };
}

const TEST_ID = 'mock-test';

const STANDARD: WorkoutInfo[] = [
  workout('mock-tour', 'Quick Tour', 'A bit of everything in three minutes.', [
    ramp(40, 0.4, 0.75, 'Easy to begin with.'),
    ...intervals(3, [15, 1.15], [10, 0.5]),
    free(25, 'The road is yours for a moment. Shift as you like.'),
    steady(20, 0.95),
    ramp(20, 0.6, 0.35),
  ]),
  workout('mock-blocks', 'Two Long Blocks', 'Steady work, with a rest between.', [
    ramp(480, 0.4, 0.75),
    steady(1080, 0.88, { cadence_rpm: 90 }),
    steady(300, 0.5),
    steady(1080, 0.88, { cadence_rpm: 90 }),
    ramp(360, 0.6, 0.35),
  ]),
  workout('mock-short', 'Hard Halves', 'Half minutes, hard and easy in turn.', [
    ramp(600, 0.4, 0.8),
    ...intervals(12, [30, 1.25], [30, 0.5]),
    steady(300, 0.5),
    ...intervals(12, [30, 1.25], [30, 0.5]),
    ramp(420, 0.6, 0.35),
  ]),
  workout(TEST_ID, 'Little Ramp Test', 'A step harder every 20 seconds. The summary suggests an FTP.', [
    ramp(20, 0.4, 0.5),
    ...Array.from({ length: 12 }, (_, i) => steady(20, 0.6 + 0.08 * i)),
  ]),
];

const WAITING: WorkoutState = {
  state: 'none',
  workout_id: null,
  ftp_w: null,
  intensity_pct: 100,
  segment: null,
  target_w: null,
  segment_left_s: null,
  workout_left_s: null,
  next_target_w: null,
};

/** Workouts as the bridge would offer them and go through them. Time passes only in `step`. */
export class MockWorkouts {
  private workouts = STANDARD;
  private chosen: WorkoutInfo | null = null;
  private state: WorkoutState['state'] = 'none';
  private ftpW = 0;
  private intensity = 100;
  private index = 0;
  private elapsed = 0;
  private parts: { seconds: number; asked: number; done: number }[] = [];
  private judged = 0;
  private held = 0;
  private skipped = 0;
  private added = 0;
  private reported = '';

  constructor(private readonly emit: (message: Message) => void) {}

  get running(): boolean {
    return this.state === 'running';
  }

  /** What to hold now; `null` if that is up to the rider. */
  get target(): number | null {
    return this.running ? this.watts(this.index, this.elapsed) : null;
  }

  publishAll(): void {
    this.publishList();
    this.reported = '';
    this.publishChange();
  }

  /** False if the command is none of ours. */
  handle(command: ClientCommand, riding: boolean, refuse: Refuse): boolean {
    switch (command.type) {
      case 'workouts.get_list':
        this.publishList();
        return true;
      case 'workouts.select': {
        const { workout_id } = command.data;
        const found = this.workouts.find(({ id }) => id === workout_id) ?? null;
        if (riding) refuse(DURING_RIDE);
        else if (workout_id !== null && !found) refuse("This workout isn't there any more.");
        else this.choose(found);
        return true;
      }
      case 'workouts.add':
        this.add(command.data.file_name, command.data.content, refuse);
        return true;
      case 'workouts.remove': {
        const { workout_id } = command.data;
        const found = this.workouts.find(({ id }) => id === workout_id);
        if (found?.source !== 'own') refuse('Only workouts you added yourself can be removed.');
        else if (riding && found === this.chosen) refuse(DURING_RIDE);
        else {
          this.workouts = this.workouts.filter((w) => w !== found);
          if (found === this.chosen) this.choose(null);
          this.publishList();
        }
        return true;
      }
      case 'workouts.skip':
        if (this.running && command.data.segment === this.index) {
          this.skipped++;
          this.next(0);
        }
        return true;
      case 'workouts.leave':
        if (this.running) this.state = 'left';
        return true;
      default:
        return false;
    }
  }

  /** With the ride. Returns why not, if it can't. */
  start(ftpW: number | undefined): string | null {
    if (!this.chosen) return null;
    if (ftpW === undefined) return 'The workout needs your FTP.';
    this.ftpW = ftpW;
    this.intensity = 100;
    this.index = this.elapsed = this.judged = this.held = this.skipped = 0;
    this.parts = this.chosen.segments.map(() => ({ seconds: 0, asked: 0, done: 0 }));
    this.state = 'running';
    return null;
  }

  finish(): WorkoutResult | null {
    if (!this.chosen || this.state === 'chosen') return null;
    const { segments, name, id } = this.chosen;
    const parts = this.parts
      .map(({ seconds, asked, done }, i) => ({
        duration_s: seconds,
        target_w: segments[i]!.kind === 'free' ? null : asked / seconds,
        power_w: done / seconds,
      }))
      .filter(({ duration_s }) => duration_s >= 1);
    const best = Math.max(0, ...parts.map(({ power_w }) => power_w));
    const result: WorkoutResult = {
      ...{ name, parts },
      ftp_w: this.ftpW,
      intensity_pct: this.intensity,
      completed: this.state === 'finished',
      skipped: this.skipped,
      held_pct: this.judged > 0 ? (100 * this.held) / this.judged : null,
      suggested_ftp_w: id === TEST_ID && best > 0 && this.skipped === 0 ? Math.round(best * 0.75) : null,
    };
    this.choose(null);
    return result;
  }

  /** False if a shift is one of gears. */
  shift(steps: number): boolean {
    if (this.target === null) return false;
    this.intensity = Math.min(Math.max(this.intensity + 2 * steps, 50), 150);
    return true;
  }

  /** While riding, not while paused. */
  step(dt: number, powerW: number): void {
    if (!this.running) return;
    const part = this.parts[this.index]!;
    const target = this.target;
    part.seconds += dt;
    part.done += powerW * dt;
    if (target !== null) {
      part.asked += target * dt;
      if (this.elapsed >= SETTLE_S) {
        this.judged += dt;
        if (Math.abs(powerW - target) <= Math.max(target * 0.05, 10)) this.held += dt;
      }
    }
    this.elapsed += dt;
    const over = this.elapsed - this.chosen!.segments[this.index]!.duration_s;
    if (over >= 0) this.next(over);
  }

  publishChange(): void {
    const data = this.snapshot();
    const text = JSON.stringify(data);
    if (text === this.reported) return;
    this.reported = text;
    this.emit({ type: 'workout.state', data });
  }

  snapshot(): WorkoutState {
    const { chosen, state } = this;
    if (!chosen) return WAITING;
    if (state === 'chosen') return { ...WAITING, state, workout_id: chosen.id };
    const about = {
      ...{ ...WAITING, state, workout_id: chosen.id },
      ...{ ftp_w: this.ftpW, intensity_pct: this.intensity },
    };
    if (!this.running) return about;
    const left = Math.max(1, Math.ceil(chosen.segments[this.index]!.duration_s - this.elapsed));
    const later = chosen.segments.slice(this.index + 1);
    return {
      ...about,
      segment: this.index,
      target_w: this.target,
      segment_left_s: left,
      workout_left_s: later.reduce((sum, s) => sum + s.duration_s, left),
      next_target_w: later.length > 0 ? this.watts(this.index + 1, 0) : null,
    };
  }

  private choose(workout: WorkoutInfo | null): void {
    this.chosen = workout;
    this.state = workout ? 'chosen' : 'none';
  }

  private next(elapsed: number): void {
    if (this.index + 1 === this.chosen!.segments.length) {
      this.state = 'finished';
      return;
    }
    this.index++;
    this.elapsed = elapsed;
  }

  private watts(index: number, elapsed: number): number | null {
    const { start, end, duration_s } = this.chosen!.segments[index]!;
    if (start === null || end === null) return null;
    const steps = Math.max(1, Math.floor(duration_s / RAMP_STEP_S) - 1);
    const share = Math.min(Math.floor(elapsed / RAMP_STEP_S) / steps, 1);
    const power = start + (end - start) * share;
    return Math.round((power * this.ftpW * this.intensity) / 100);
  }

  private add(fileName: string, content: string, refuse: Refuse): void {
    const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const segments = readZwo(text);
    if (typeof segments === 'string') return refuse(segments);
    const name = /<name>([^<]+)<\/name>/i.exec(text)?.[1]?.trim();
    const own = workout(
      `own:${++this.added}`,
      name || fileName.replace(/\.zwo$/i, ''),
      null,
      segments,
      'own',
    );
    const same = this.workouts.find(
      (w) => w.source === 'own' && JSON.stringify([w.name, w.segments]) === JSON.stringify([own.name, segments]),
    );
    if (!same) this.workouts = [...this.workouts, own];
    this.publishList();
    this.emit({
      type: 'workouts.added',
      data: { workout_id: (same ?? own).id, already_there: same !== undefined },
    });
  }

  private publishList(): void {
    this.emit({ type: 'workouts.list', data: { workouts: this.workouts } });
  }
}

/** Enough of the format to try the upload. The bridge reads it properly. Or what is wrong. */
export function readZwo(text: string): WorkoutSegment[] | string {
  const body = /<workout>([\s\S]*)<\/workout>/i.exec(text)?.[1];
  if (!/<workout_file/i.test(text) || body === undefined) return NOT_A_WORKOUT;
  const segments: WorkoutSegment[] = [];
  for (const [, tag = '', attributes = ''] of body.matchAll(/<([a-z]+)\b([^>]*)>/gi)) {
    const value = (name: string): number =>
      Number(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(attributes)?.[1] ?? NaN);
    switch (tag.toLowerCase()) {
      case 'warmup':
      case 'cooldown':
      case 'ramp':
        segments.push(ramp(value('Duration'), value('PowerLow'), value('PowerHigh')));
        break;
      case 'steadystate':
        segments.push(steady(value('Duration'), value('Power')));
        break;
      case 'freeride':
        segments.push(free(value('Duration')));
        break;
      case 'intervalst':
        segments.push(
          ...intervals(
            Math.min(value('Repeat') || 1, 100),
            [value('OnDuration'), value('OnPower')],
            [value('OffDuration'), value('OffPower')],
          ),
        );
        break;
      case 'textevent':
        break;
      default:
        return `The workout has a part that FreeWheel doesn't know: ${tag.toLowerCase()}.`;
    }
  }
  const usable = segments.every(
    ({ kind, duration_s, start, end }) =>
      duration_s > 0 && (kind === 'free' || (Number.isFinite(start) && Number.isFinite(end))),
  );
  if (!usable) return 'A part of the workout has no duration or no power.';
  return segments.length > 0 ? segments : 'The workout has nothing to ride in it.';
}
