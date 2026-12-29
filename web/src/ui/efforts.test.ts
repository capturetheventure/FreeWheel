import { expect, it } from 'vitest';
import type { Effort, EffortsState, EffortUnderWay, RouteLoaded } from '../net/protocol';
import { bestLapOf, groupEfforts, noticeOf, resultOf } from './efforts';

const climb = { name: 'The climb', start_m: 1000, length_m: 1200, gain_m: 72 };
const route: RouteLoaded = {
  ...{ id: 'r', name: 'R', is_loop: true, total_distance_m: 5000, climbs: [climb] },
  points: [0, 5000].map((distance_m) => ({ distance_m, x_m: 0, y_m: distance_m, elevation_m: 0 })),
};
const nothing: EffortsState = { under_way: [], finished: [], climb_bests_s: [], lap_best_s: null };
const at = (position: number, elapsed = 100) => ({
  route_position_m: position,
  session_elapsed_s: elapsed,
  session_state: 'riding' as const,
});
const way = (change: Partial<EffortUnderWay> = {}): EffortUnderWay => ({
  ...{ kind: 'climb', climb: 0, name: 'The climb', lap: 1, started_at_s: 90 },
  ...{ behind_s: null, paused: false },
  ...change,
});
const effort = (change: Partial<Effort> = {}): Effort => ({
  ...{ kind: 'climb', name: 'The climb', lap: 1, start_m: 1000, length_m: 1200 },
  ...{ started_at_s: 100, time_s: 200.9, paused: false, counts: true, best_s: null, is_record: true },
  ...change,
});
const lap = (n: number, time_s: number, best_s: number | null, is_record: boolean) =>
  effort({ kind: 'lap', name: `Lap ${n}`, lap: n, start_m: 0, time_s, best_s, is_record });

it('says what is coming shortly before the foot, with the time to beat', () => {
  const efforts = { ...nothing, climb_bests_s: [231.4] };
  expect(noticeOf(route, efforts, at(650))).toBeNull();
  expect(noticeOf(route, efforts, at(750))).toEqual({
    ...{ at: 'foot', name: 'The climb', lengthM: 1200, bestS: 231.4 },
    averagePct: expect.closeTo(6),
  });
  expect(noticeOf(route, nothing, at(1010))).toMatchObject({ at: 'foot', bestS: null });
  expect(noticeOf(route, nothing, at(1100))).toBeNull(); // whoever was put here has no time
});

it('sees a foot just behind the start line of a loop', () => {
  const near = { ...route, climbs: [{ ...climb, start_m: 100 }] };
  expect(noticeOf(near, nothing, at(4900))?.at).toBe('foot');
  expect(noticeOf({ ...near, is_loop: false }, nothing, at(4900))).toBeNull();
});

it('tells how it is going on the way', () => {
  const note = (change: Partial<EffortUnderWay>) => {
    const under_way = [way({ kind: 'lap', climb: null, name: 'Lap 1' }), way(change)];
    return noticeOf(route, { ...nothing, under_way }, at(1300));
  };
  expect(note({})).toEqual({ at: 'way', name: 'The climb', timeS: 10, note: '', ahead: false });
  expect(note({ behind_s: -4 })).toMatchObject({ note: '4 s ahead', ahead: true });
  expect(note({ behind_s: 75 })).toMatchObject({ note: '1:15 min behind', ahead: false });
  expect(note({ behind_s: 0 })).toMatchObject({ note: 'Level with your best' });
  expect(note({ behind_s: -4, paused: true })).toMatchObject({
    note: 'With a pause, so no record',
    ahead: false,
  });
});

it('shows nothing of a lap until it is done', () => {
  const under_way = [way({ kind: 'lap', climb: null, name: 'Lap 1', behind_s: 3 })];
  expect(noticeOf(route, { ...nothing, under_way }, at(3000))).toBeNull();
  const finished = [effort(), lap(1, 900, null, true)];
  expect(noticeOf(route, { ...nothing, under_way, finished }, at(10))).toMatchObject({
    ...{ at: 'end', name: 'Lap 1', timeS: 900, record: true },
  });
});

it('has nothing to say without a course, a ride or a bridge that times them', () => {
  expect(noticeOf(null, nothing, at(900))).toBeNull();
  expect(noticeOf(route, null, at(900))).toBeNull();
  expect(noticeOf(route, nothing, null)).toBeNull();
  expect(noticeOf(route, nothing, { ...at(900), session_state: 'not_started' })).toBeNull();
});

it('compares the two times as they read', () => {
  expect(resultOf(effort())).toBe('Now the time to beat');
  expect(resultOf(effort({ best_s: 205.1 }))).toBe('New best, 5 s faster');
  expect(resultOf(effort({ best_s: 200.95 }))).toBe('New best');
  expect(resultOf(effort({ best_s: 195, is_record: false }))).toBe('5 s off your best');
  expect(resultOf(effort({ best_s: 200.1, is_record: false }))).toBe('Just off your best');
  // The bridge takes the record from a ride that is discarded.
  expect(resultOf(effort({ best_s: 205.1, is_record: false }))).toBe('Faster than your best, but not kept');
  expect(resultOf(effort({ counts: false, is_record: false }))).toBe('With a pause, so no record');
  expect(resultOf(effort({ is_record: false }))).toBe(''); // nobody said who is riding
});

it('keeps the summary short: every climb once, and the laps', () => {
  const again = effort({ lap: 2, time_s: 190.2, best_s: 200.9 });
  const second = effort({ name: 'Climb 2', start_m: 3000, time_s: 90, best_s: 85, is_record: false });
  const groups = groupEfforts([
    second,
    effort(),
    lap(1, 900, 950, true),
    again,
    lap(2, 910, 900, false),
  ]);
  expect(groups).toEqual([
    { name: 'The climb', timeS: 190.2, notes: ['Lap 2, the best of 2', 'Now the time to beat'], record: true },
    { name: 'Climb 2', timeS: 90, notes: ['5 s off your best'], record: false },
    { name: 'Fastest lap', timeS: 900, notes: ['Lap 1, the best of 2', 'New best, 50 s faster'], record: true },
  ]);
});

it('prefers a time that counts to a faster one with a pause in it', () => {
  const [group] = groupEfforts([
    effort({ time_s: 150, counts: false, is_record: false }),
    effort({ lap: 2, time_s: 200 }),
  ]);
  expect(group).toMatchObject({ timeS: 200, record: true });
});

it('knows whose best lap it is', () => {
  const laps = [{ route_id: 'r', profile_id: 'anna', time_s: 900 }];
  expect(bestLapOf(laps, 'r', 'anna')).toBe(900);
  expect(bestLapOf(laps, 'r', 'tom')).toBeNull();
  expect(bestLapOf(laps, 'r', undefined)).toBeNull();
  expect(bestLapOf(null, 'r', 'anna')).toBeNull();
});
