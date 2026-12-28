import { expect, it } from 'vitest';
import type { ServerMessage, WorkoutInfo, WorkoutState } from '../net/protocol';
import { MockWorkouts } from '../net/mockWorkouts';
import { RideEvents, type Followed } from './events';

const sim = (gear: number) => ({ mode: 'sim' as const, gear });

function run(...states: Partial<Followed>[]) {
  const events = new RideEvents();
  const none: Followed = { session: 'riding', trainer: null, workouts: null, workout: null };
  return states.map((state) => events.next({ ...none, ...state }));
}

it('signals start, pause and finish, but not coming back from a pause', () => {
  const heard = run(
    ...(['not_started', 'riding', 'riding', 'paused', 'riding', 'paused', 'not_started'] as const).map(
      (session) => ({ session, trainer: null }),
    ),
  );
  expect(heard.map(({ cue }) => cue)).toEqual([
    null, 'ride-started', null, 'ride-paused', null, 'ride-paused', 'ride-finished',
  ]);
});

it('clicks once for each change of gear on the road', () => {
  const session = 'riding' as const;
  const heard = run(
    { session, trainer: null },
    { session, trainer: sim(12) }, // the trainer connected
    { session, trainer: sim(12) },
    { session, trainer: sim(13) },
    { session, trainer: sim(11) },
    { session, trainer: { mode: 'erg', gear: 11 } },
    { session, trainer: { mode: 'erg', gear: 12 } },
    { session, trainer: sim(14) },
    { session: 'not_started', trainer: sim(14) },
    { session: 'not_started', trainer: sim(12) }, // back to the middle for the next ride
  );
  expect(heard.map(({ shifted }) => shifted)).toEqual([false, false, false, true, true, false, false, false, false, false]);
});

/** Rides the mock's first workout, and gives back what was heard after how many seconds. */
function hear(during: (mock: MockWorkouts, second: number) => void = () => {}) {
  const events = new RideEvents();
  let workouts: WorkoutInfo[] | null = null;
  let workout: WorkoutState | null = null;
  const heard: [second: number, cue: string][] = [];
  let second = 0;
  const follow = () => {
    // Twice, as other things change more often than the workout does.
    for (let i = 0; i < 2; i++) {
      const { cue } = events.next({ session: 'riding', trainer: null, workouts, workout });
      if (cue) heard.push([second, cue]);
    }
  };
  const mock = new MockWorkouts(({ type, data }: Pick<ServerMessage, 'type' | 'data'>) => {
    if (type === 'workouts.list') ({ workouts } = data as { workouts: WorkoutInfo[] });
    if (type === 'workout.state') workout = data as WorkoutState;
    follow();
  });
  mock.publishAll();
  const { id, duration_s, segments } = workouts![0]!;
  mock.handle({ type: 'workouts.select', data: { workout_id: id } }, false, () => {});
  mock.publishChange();
  mock.start(200);
  for (; second <= duration_s + 5; second++) {
    mock.publishChange();
    during(mock, second);
    mock.publishChange();
    mock.step(1, 150);
  }
  return { heard, segments };
}

it('announces the end of every part of a workout five seconds ahead, and then the change', () => {
  const { heard, segments } = hear();
  let end = 0;
  expect(heard).toEqual(
    segments.flatMap(({ duration_s }) => {
      end += duration_s;
      return [[end - 5, 'segment-coming'], [end, 'segment-changed']];
    }),
  );
});

it('signals a skipped part, but not leaving the workout or the end of the ride', () => {
  const skip = (mock: MockWorkouts, second: number) => {
    if (second === 3) mock.handle({ type: 'workouts.skip', data: { segment: 0 } }, true, () => {});
    if (second === 6) mock.handle({ type: 'workouts.leave' }, true, () => {});
  };
  expect(hear(skip).heard).toEqual([[3, 'segment-changed']]);
  expect(hear((mock, second) => void (second === 3 && mock.finish())).heard).toEqual([]);
});
