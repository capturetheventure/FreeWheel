import type {
  Effort,
  EffortsState,
  RouteClimb,
  RouteLoaded,
  ServerMessage,
  TelemetryState,
} from './protocol';

type Message = Pick<ServerMessage, 'type' | 'data'>;

const CELL_M = 10;
const SMOOTH_CELLS = 5;
const RESULT_S = 20;

/** The climbs worth a name, by the rules of the bridge's `routes/climbs.py`. */
export function findClimbs(route: Omit<RouteLoaded, 'id'>): RouteClimb[] {
  const { points, total_distance_m: total, is_loop: isLoop } = route;
  const cells = Math.max(1, Math.round(total / CELL_M));
  const cell = total / cells;
  let next = 1;
  const heights = Array.from({ length: cells + 1 }, (_, i) => {
    while (next < points.length - 1 && points[next]!.distance_m < i * cell) next++;
    const [a, b] = [points[next - 1]!, points[next]!];
    const share = Math.min(1, (i * cell - a.distance_m) / (b.distance_m - a.distance_m));
    return a.elevation_m + share * (b.elevation_m - a.elevation_m);
  });
  const average = (i: number) => {
    const reach = isLoop ? SMOOTH_CELLS : Math.min(SMOOTH_CELLS, i, cells - i);
    let sum = 0;
    for (let k = i - reach; k <= i + reach; k++) sum += heights[isLoop ? (k + cells) % cells : k]!;
    return sum / (2 * reach + 1);
  };
  let smooth = heights.map((_, i) => average(i));
  // Laid out from its lowest point, no climb of a loop is cut in two.
  const first = isLoop ? smooth.indexOf(Math.min(...smooth.slice(0, cells))) : 0;
  if (isLoop) smooth = smooth.map((_, i) => smooth[(first + i) % cells]!);

  const parts: { start: number; end: number }[] = [];
  for (let i = 0; i < cells; i++) {
    if (((smooth[i + 1]! - smooth[i]!) / cell) * 100 < 2) continue;
    const last = parts.at(-1);
    const joins = last && (i - last.end) * cell <= 150 && smooth[last.end]! - smooth[i]! <= 3;
    if (joins) last.end = i + 1;
    else parts.push({ start: i, end: i + 1 });
  }
  const found = parts
    .map(({ start, end }) => ({
      start_m: ((first + start) % cells) * cell,
      length_m: (end - start) * cell,
      gain_m: smooth[end]! - smooth[start]!,
    }))
    .filter(({ length_m, gain_m }) => length_m >= 400 && gain_m >= Math.max(15, 0.03 * length_m))
    .sort((a, b) => a.start_m - b.start_m);
  return found.map((climb, i) => ({
    name: found.length === 1 ? 'The climb' : `Climb ${i + 1}`,
    ...climb,
  }));
}

/** A time, and when each tenth of a kilometre was done on the way. */
interface Best {
  time_s: number;
  splits: number[];
}

interface Open {
  climb: number | null;
  name: string;
  lap: number;
  start_m: number;
  length_m: number;
  lineM: number;
  startedAt: number;
  splits: number[];
  stoppedS: number;
}

const SPLIT_M = 100;

/**
 * Times climbs and laps as the bridge does, but remembers records only until the page is
 * reloaded, and by route instead of by road.
 */
export class MockEfforts {
  private route: RouteLoaded | null = null;
  private profileId: string | null = null;
  private riding = false;
  private open: Open[] = [];
  private finished: Effort[] = [];
  private at = { distance: 0, elapsed: 0 };
  private bests = new Map<string, Best>();
  private before = this.bests;
  private published = '';

  constructor(private readonly emit: (message: Message) => void) {}

  changeRoute(route: RouteLoaded | null): void {
    this.route = route;
    this.open = [];
  }

  start(profileId: string | null): void {
    this.profileId = profileId;
    this.riding = true;
    this.open = [];
    this.finished = [];
    this.at = { distance: 0, elapsed: 0 };
    this.before = new Map(this.bests);
  }

  /** The efforts of the ride. One that isn't kept can't have set a record. */
  finish(keep: boolean): Effort[] {
    const efforts = this.finished.map((e) => (keep ? e : { ...e, is_record: false }));
    if (!keep) this.bests = this.before;
    this.riding = false;
    this.open = [];
    this.finished = [];
    queueMicrotask(() => this.publishRecords());
    return efforts;
  }

  step(dt: number, now: Pick<TelemetryState, 'session_state' | 'session_elapsed_s' | 'distance_m'>): void {
    const { route } = this;
    if (!this.riding || !route) return;
    if (now.session_state === 'paused') {
      for (const each of this.open) each.stoppedS += dt;
      return;
    }
    const from = this.at;
    const to = { distance: now.distance_m, elapsed: now.session_elapsed_s ?? 0 };
    if (to.distance <= from.distance) return;
    const timeAt = (m: number) =>
      from.elapsed + ((m - from.distance) / (to.distance - from.distance)) * (to.elapsed - from.elapsed);

    for (const each of [...this.open]) this.carryOn(each, to.distance, timeAt);
    const total = route.total_distance_m;
    const starts = [
      { climb: null, start_m: 0, length_m: total },
      ...(route.climbs ?? []).map(({ start_m, length_m }, climb) => ({ climb, start_m, length_m })),
    ];
    for (const { climb, start_m, length_m } of starts) {
      const lap = route.is_loop ? Math.max(0, Math.ceil((from.distance - start_m) / total)) : 0;
      const lineM = start_m + lap * total;
      if (lineM < from.distance || lineM >= to.distance) continue;
      const each: Open = {
        ...{ climb, lap: lap + 1, start_m, length_m, lineM, startedAt: timeAt(lineM) },
        name:
          climb !== null
            ? route.climbs![climb]!.name
            : route.is_loop
              ? `Lap ${lap + 1}`
              : 'The whole route',
        ...{ splits: [], stoppedS: 0 },
      };
      this.open.push(each);
      this.carryOn(each, to.distance, timeAt);
    }
    this.at = to;
  }

  publishAll(): void {
    this.published = '';
    this.publishRecords();
    this.publishChange();
  }

  publishChange(): void {
    const data = this.snapshot();
    const text = JSON.stringify(data);
    if (text === this.published) return;
    this.published = text;
    this.emit({ type: 'efforts.state', data });
  }

  private snapshot(): EffortsState {
    const { route } = this;
    if (!route || !this.riding) {
      return { under_way: [], finished: [], climb_bests_s: [], lap_best_s: null };
    }
    const { distance, elapsed } = this.at;
    return {
      under_way: this.open.map((each) => {
        const best = this.best(each.climb);
        const done = (distance - each.lineM) / SPLIT_M;
        const i = Math.floor(done);
        const [a, b] = [i > 0 ? best?.splits[i - 1] : 0, best?.splits[i] ?? best?.time_s];
        const then = a === undefined || b === undefined ? null : a + (b - a) * (done - i);
        return {
          ...{ kind: each.climb === null ? ('lap' as const) : ('climb' as const), climb: each.climb },
          ...{ name: each.name, lap: each.lap, started_at_s: each.startedAt },
          behind_s: then === null || i < 1 ? null : Math.round(elapsed - each.startedAt - then),
          paused: each.stoppedS > 0,
        };
      }),
      finished: this.finished.filter((e) => elapsed - e.started_at_s - e.time_s < RESULT_S),
      climb_bests_s: (route.climbs ?? []).map((_, i) => this.best(i)?.time_s ?? null),
      lap_best_s: this.best(null)?.time_s ?? null,
    };
  }

  private carryOn(each: Open, distance: number, timeAt: (m: number) => number): void {
    for (;;) {
      const line = each.lineM + Math.min((each.splits.length + 1) * SPLIT_M, each.length_m);
      if (line >= distance) return;
      const time = timeAt(line) - each.startedAt;
      if (line < each.lineM + each.length_m) each.splits.push(time);
      else return this.end(each, time);
    }
  }

  private end(each: Open, time_s: number): void {
    const { climb, name, lap, start_m, length_m, startedAt, stoppedS, splits } = each;
    const best_s = this.best(climb)?.time_s ?? null;
    const counts = climb === null ? stoppedS <= time_s / 10 : stoppedS === 0;
    const is_record = this.profileId !== null && counts && (best_s === null || time_s < best_s);
    this.finished.push({
      ...{ kind: climb === null ? 'lap' : 'climb', name, lap, start_m, length_m, time_s },
      ...{ started_at_s: startedAt, paused: stoppedS > 0, counts, best_s, is_record },
    });
    if (is_record) this.bests.set(this.key(climb), { time_s, splits });
    this.open = this.open.filter((other) => other !== each);
  }

  private key = (climb: number | null) =>
    JSON.stringify([this.route?.id, this.profileId, climb]);

  private best(climb: number | null): Best | undefined {
    return this.bests.get(this.key(climb));
  }

  private publishRecords(): void {
    const laps = [...this.bests].flatMap(([key, { time_s }]) => {
      const [route_id, profile_id, climb] = JSON.parse(key) as [string, string, number | null];
      return climb === null ? [{ route_id, profile_id, time_s }] : [];
    });
    this.emit({ type: 'records.list', data: { laps } });
  }
}
