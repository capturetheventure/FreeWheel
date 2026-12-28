import { expect, it } from 'vitest';
import type { WorkoutInfo, WorkoutResult, WorkoutSegment, WorkoutState } from '../net/protocol';
import {
  effortOf,
  formatLength,
  judge,
  nameOf,
  nowIn,
  outcomeOf,
  pictureOf,
  pictureOfWorkout,
  suggestionOf,
} from './workouts';

const segment = (change: Partial<WorkoutSegment>): WorkoutSegment => ({
  ...{ kind: 'steady', duration_s: 60, start: 0.5, end: 0.5 },
  ...{ cadence_rpm: null, notes: [], rep: null, reps: null },
  ...change,
});
const free = segment({ kind: 'free', start: null, end: null });
const workout: WorkoutInfo = {
  ...{ id: 'w', name: 'W', description: null, source: 'own', duration_s: 240 },
  segments: [
    segment({ kind: 'ramp', start: 0.4, end: 0.8, notes: [{ at_s: 20, text: 'Spin.' }] }),
    segment({ start: 1, end: 1, rep: 1, reps: 2 }),
    free,
    segment({}),
  ],
};

it('draws blocks in the colours of their zones, and splits ramps between them', () => {
  const { shapes, heightOf } = pictureOfWorkout(workout);
  expect(shapes.map(({ zone }) => zone)).toEqual([0, 1, 2, 3, 'free', 0]);
  expect(shapes[0]!.path).toMatch(/^M0\.00 100V/);
  expect(shapes.at(-1)!.path).toContain('L1000.00');
  expect(heightOf(1)).toBeGreaterThan(75); // room above, though nothing is harder
  // A cooldown gets into the same zones the other way round.
  const down = pictureOf([{ seconds: 60, start: 0.8, end: 0.4 }]);
  expect(down.shapes.map(({ zone }) => zone)).toEqual([2, 1, 0]);
});

it('keeps a sprint from making everything else tiny', () => {
  const { heightOf } = pictureOf([{ seconds: 5, start: 4, end: 4 }]);
  expect(heightOf(1)).toBeGreaterThan(45);
  expect(heightOf(4)).toBe(100);
});

it('sums up how hard it is, without what is free', () => {
  expect(effortOf(workout)).toEqual({ highest: 1, average: expect.closeTo(0.7) });
  expect(effortOf({ ...workout, segments: [free] })).toBeNull();
});

it('names segments and lengths', () => {
  expect(workout.segments.map(nameOf)).toEqual([
    'Building up',
    'Interval 1 of 2',
    'Ride freely',
    'Recovery',
  ]);
  expect([45, 60, 90, 3600].map(formatLength)).toEqual(['45 s', '1 min', '1:30 min', '60 min']);
});

const running = (change: Partial<WorkoutState>): WorkoutState => ({
  ...{ state: 'running', workout_id: 'w', ftp_w: 200, intensity_pct: 100, segment: 0 },
  ...{ target_w: 100, segment_left_s: 35, workout_left_s: 215, next_target_w: 200 },
  ...change,
});

it('knows what is on, what comes next and when to count down', () => {
  expect(nowIn([workout], running({}))).toMatchObject({
    ...{ name: 'Building up', zone: 0, leftS: 35, note: 'Spin.', countIn: null },
    next: { targetW: 200 },
    progress: expect.closeTo(25 / 240),
  });
  expect(nowIn([workout], running({ segment_left_s: 3 }))).toMatchObject({ countIn: 3, note: null });
  const last = running({ segment: 3, next_target_w: null, workout_left_s: 60, segment_left_s: 60 });
  expect(nowIn([workout], last)).toMatchObject({ next: null });
});

it('shows nothing of a workout it does not know, or that is not on', () => {
  expect(nowIn([workout], running({ workout_id: 'other' }))).toBeNull();
  expect(nowIn([workout], running({ state: 'left' }))).toBeNull();
  expect(nowIn(null, running({}))).toBeNull();
  expect(nowIn([workout], null)).toBeNull();
});

it('says when parts were skipped', () => {
  const result = (change: Partial<WorkoutResult>): WorkoutResult => ({
    ...{ name: 'W', ftp_w: 200, intensity_pct: 100, completed: true, skipped: 0 },
    ...{ held_pct: null, parts: [], suggested_ftp_w: null, ...change },
  });
  expect(outcomeOf(result({ held_pct: 91 }))).toBe('Ridden to the end, on target 91 % of the time.');
  expect(outcomeOf(result({ skipped: 1 }))).toBe('Reached the end, 1 part skipped.');
  expect(outcomeOf(result({ completed: false, skipped: 2 }))).toBe('Not ridden to the end, 2 parts skipped.');
});

it('does not call a low test result the FTP, since the rider may just have stopped', () => {
  expect(suggestionOf(220, 200)).toContain('puts your FTP at 220 W');
  expect(suggestionOf(200, 200)).toContain('is set to 200 W');
  expect(suggestionOf(120, 200)).toMatch(/^If you stopped because you couldn't go on.*keep the 200 W/);
});

it('says whose FTP a test is about, also in the warning', () => {
  expect(suggestionOf(220, 200, 'Anna')).toContain('puts Anna’s FTP at 220 W');
  expect(suggestionOf(200, 200, 'Anna')).toBe('Anna’s FTP is set to 200 W, as this test says.');
  const low = suggestionOf(120, 200, 'Anna');
  expect(low).toMatch(/^If this was as far as Anna could go, Anna’s FTP is about 120 W.*keep the 200 W/);
  expect(low).not.toMatch(/\byour?\b/i);
});

it('is as strict as the bridge', () => {
  expect([judge(110, 100), judge(111, 100), judge(89, 100)]).toEqual(['on', 'above', 'below']);
  expect([judge(315, 300), judge(316, 300)]).toEqual(['on', 'above']);
});
