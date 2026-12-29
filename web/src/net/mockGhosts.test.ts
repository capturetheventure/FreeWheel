import { expect, it } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { MockGhosts } from './mockGhosts';
import type { GhostLoaded, GhostsList, RiderProfile, ServerMessage } from './protocol';

it('has the ride that got furthest ride along, as the bridge does', async () => {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const last = <T>(type: ServerMessage['type']) => seen.findLast((m) => m.type === type)?.data as T;
  const mock = new MockGhosts((message) => void seen.push(message));
  const anna = { id: 'anna', ghost: 'best' } as RiderProfile;
  const ride = async (id: string, seconds: number, rider = anna) => {
    mock.start(id, rider);
    for (let s = 0; s <= seconds; s++) {
      mock.step({ session_elapsed_s: s, distance_m: s * 10, cadence_rpm: 90, power_w: 200 });
    }
    mock.finish(true, []);
    await Promise.resolve();
  };
  mock.changeRoute({ ...createDemoRoute(), id: 'loop' });
  await ride('short', 20);
  expect(last<GhostsList>('ghosts.list').rides).toEqual([]);
  await ride('a', 90);
  await ride('b', 60);
  const { rides } = last<GhostsList>('ghosts.list');
  expect(rides.map(({ ride_id, best }) => [ride_id, best])).toEqual([['b', false], ['a', true]]);
  mock.start('now', anna);
  expect(last<GhostLoaded>('ghost.loaded')).toMatchObject({ for_ride: 'now', ghost: { ride_id: 'a' } });
  expect(last<GhostLoaded>('ghost.loaded').ghost!.distance_m).toHaveLength(91);
  mock.start('now', { ...anna, ghost: 'b' });
  expect(last<GhostLoaded>('ghost.loaded').ghost!.ride_id).toBe('b');
  const { length } = seen;
  mock.start('now', { ...anna, ghost: 'off' });
  mock.start('now', { ...anna, id: 'tom' });
  expect(seen).toHaveLength(length);
});
