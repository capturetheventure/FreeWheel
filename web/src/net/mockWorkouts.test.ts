import { expect, it } from 'vitest';
import { MockWorkouts, readZwo } from './mockWorkouts';
import type { ClientCommand, ServerMessage, WorkoutInfo } from './protocol';

function setup() {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const refusals: string[] = [];
  const mock = new MockWorkouts((message) => void seen.push(message));
  const send = (command: ClientCommand, riding = false) =>
    mock.handle(command, riding, (why) => void refusals.push(why));
  const list = () =>
    (seen.findLast(({ type }) => type === 'workouts.list')!.data as { workouts: WorkoutInfo[] })
      .workouts;
  mock.publishAll();
  /** Holds the target, seconds at a time. */
  const ride = (seconds: number) => {
    for (let i = 0; i < seconds * 10; i++) mock.step(0.1, mock.target ?? 180);
  };
  return { mock, seen, refusals, send, list, ride };
}

it('goes through a whole workout', () => {
  const { mock, send, ride, list, refusals } = setup();
  const { id, duration_s } = list()[0]!;
  expect(duration_s).toBeLessThanOrEqual(240);
  send({ type: 'workouts.select', data: { workout_id: id } });
  expect(mock.snapshot()).toMatchObject({ state: 'chosen', workout_id: id });
  expect(mock.start(undefined)).not.toBeNull();
  expect(mock.start(200)).toBeNull();
  expect(mock.target).toBe(80);
  send({ type: 'workouts.select', data: { workout_id: null } }, true);
  expect(refusals).toHaveLength(1);
  expect(mock.shift(5)).toBe(true);
  expect(mock.target).toBe(88);
  send({ type: 'workouts.skip', data: { segment: 0 } }, true);
  send({ type: 'workouts.skip', data: { segment: 0 } }, true);
  expect(mock.snapshot()).toMatchObject({ segment: 1, target_w: 253, segment_left_s: 15 });
  ride(duration_s);
  expect(mock.snapshot()).toMatchObject({ state: 'finished', target_w: null });
  expect(mock.shift(1)).toBe(false);
  expect(mock.finish()).toMatchObject({ completed: true, skipped: 1, held_pct: expect.closeTo(100) });
  expect(mock.snapshot().state).toBe('none');
});

it('can be left, and suggests an FTP after its test', () => {
  const { mock, send, ride, list } = setup();
  send({ type: 'workouts.select', data: { workout_id: list().at(-1)!.id } });
  mock.start(200);
  ride(45);
  send({ type: 'workouts.leave' }, true);
  expect(mock.target).toBeNull();
  expect(mock.finish()).toMatchObject({ completed: false, suggested_ftp_w: 102 });
});

const file = (parts: string) => `<workout_file><name>Mine</name><workout>${parts}</workout></workout_file>`;

it('adds and removes files', () => {
  const { send, list, seen, refusals } = setup();
  const content = btoa(file('<SteadyState Duration="60" Power="0.8"/>'));
  const add: ClientCommand = { type: 'workouts.add', data: { file_name: 'a.zwo', content } };
  const count = list().length;
  send(add);
  expect(list()).toHaveLength(count + 1);
  const own = list().at(-1)!;
  expect(own).toMatchObject({ name: 'Mine', source: 'own', duration_s: 60 });
  send(add);
  expect(seen.at(-1)?.data).toEqual({ workout_id: own.id, already_there: true });
  send({ type: 'workouts.remove', data: { workout_id: own.id } });
  expect(list()).toHaveLength(count);
  send({ type: 'workouts.remove', data: { workout_id: list()[0]!.id } });
  expect(refusals).toHaveLength(1);
});

it('reads the common parts of a file, and says what is wrong with others', () => {
  const parts = readZwo(
    file(
      '<Warmup Duration="60" PowerLow="0.4" PowerHigh="0.7"/><FreeRide Duration="30"/>' +
        '<IntervalsT Repeat="2" OnDuration="10" OffDuration="20" OnPower="1.1" OffPower="0.5"/>',
    ),
  );
  expect(typeof parts !== 'string' && parts.map((p) => p.duration_s)).toEqual([60, 30, 10, 20, 10, 20]);
  expect(readZwo('<gpx/>')).toContain('.zwo');
  expect(readZwo(file(''))).toContain('nothing');
  expect(readZwo(file('<Juggle Duration="1"/>'))).toContain('juggle');
  expect(readZwo(file('<SteadyState Duration="60"/>'))).toContain('no power');
});
