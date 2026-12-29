import { expect, it } from 'vitest';
import { MockEfforts } from './mockEfforts';
import { MockRoutes } from './mockRoutes';
import type { BestLap, EffortsState, RouteLoaded, ServerMessage } from './protocol';

const routes = new MockRoutes(() => {}, () => {});
await routes.load();

function onDemoLoop() {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const mock = new MockEfforts((message) => void seen.push(message));
  const route = routes.selected as RouteLoaded;
  mock.changeRoute(route);
  const last = <T>(type: ServerMessage['type']) =>
    seen.findLast((message) => message.type === type)?.data as T;
  let [distance_m, session_elapsed_s] = [0, 0];
  const ride = (toM: number, mps: number) => {
    while (distance_m < toM) {
      distance_m += mps;
      session_elapsed_s += 1;
      mock.step(1, { session_state: 'riding', distance_m, session_elapsed_s });
      mock.publishChange();
    }
  };
  const start = (profile: string | null) => {
    [distance_m, session_elapsed_s] = [0, 0];
    mock.start(profile);
  };
  const pause = () => mock.step(5, { session_state: 'paused', distance_m, session_elapsed_s });
  return { mock, route, last, ride, start, pause };
}

it('finds the climbs that the bridge finds', async () => {
  const counts: Record<string, number> = {};
  for (const { id, name } of routes.list().routes) {
    routes.handle({ type: 'routes.select', data: { route_id: id } }, false, () => {});
    counts[name] = routes.selected!.climbs!.length;
  }
  routes.handle({ type: 'routes.select', data: { route_id: 'demo-loop' } }, false, () => {});
  expect(Object.values(counts)).toEqual([1, 0, 0, 5, 5, 1, 1, 3, 1, 3]);
});

it('keeps a record for each rider, and says how the next ride compares', async () => {
  const { mock, route, last, ride, start } = onDemoLoop();
  start('anna');
  ride(route.total_distance_m + 50, 10);
  const first = mock.finish(true);
  expect(first.map(({ kind, is_record }) => [kind, is_record])).toEqual([['climb', true], ['lap', true]]);
  expect(first[1]!.time_s).toBeCloseTo(route.total_distance_m / 10);
  await Promise.resolve();
  expect(last<{ laps: BestLap[] }>('records.list').laps).toEqual([
    { route_id: 'demo-loop', profile_id: 'anna', time_s: first[1]!.time_s },
  ]);

  start('anna');
  const { start_m, length_m } = route.climbs![0]!;
  ride(start_m + length_m / 2, 8);
  const behind = last<EffortsState>('efforts.state').under_way.at(-1)!;
  expect(behind).toMatchObject({ kind: 'climb', climb: 0 });
  expect(behind.behind_s).toBeCloseTo(length_m / 2 / 8 - length_m / 2 / 10, -1);
  mock.finish(false);

  start('tom');
  ride(route.total_distance_m + 50, 8);
  expect(mock.finish(true).every(({ is_record }) => is_record)).toBe(true);
});

it('counts neither a climb with a pause nor a ride that is thrown away', () => {
  const { mock, route, ride, start, pause } = onDemoLoop();
  start('anna');
  ride(route.climbs![0]!.start_m + 100, 10);
  pause();
  ride(route.total_distance_m + 50, 10);
  expect(mock.finish(true).map(({ counts }) => counts)).toEqual([false, true]);
  start('anna');
  ride(route.total_distance_m + 50, 12);
  expect(mock.finish(false).some(({ is_record }) => is_record)).toBe(false);
  start('anna');
  ride(route.total_distance_m + 50, 11);
  expect(mock.finish(true).every(({ is_record }) => is_record)).toBe(true);
});
