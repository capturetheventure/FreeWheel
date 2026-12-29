import { expect, it } from 'vitest';
import type { GhostRide } from '../net/protocol';
import { createDemoRoute } from '../route/demoRoute';
import { chosenGhost, ghostFigures, ghostNote, ghostsFor, GhostWatch } from './ghost';

const route = { ...createDemoRoute(), id: 'loop' };

/** 10 m/s for 100 s. */
function watch(on = route) {
  const ghost = new GhostWatch();
  const seconds = Array.from({ length: 101 }, (_, s) => s);
  ghost.load(
    {
      for_ride: 'now',
      ghost: {
        ...{ ride_id: 'then', started_at: '', distance_m: seconds.map((s) => s * 10) },
        ...{ cadence_rpm: seconds.map(() => 90), power_w: seconds.map(() => 200) },
      },
    },
    on,
  );
  return (session_elapsed_s: number | null, distance_m: number, ride_id: string | null = 'now') =>
    ghost.look({ session_elapsed_s, distance_m, ride_id });
}

it('says how far apart in time they are, and who is ahead', () => {
  const look = watch();
  expect(ghostNote(look(3, 20))).toBeNull(); // they have only just set off
  expect(ghostNote(look(20, 200))).toBe('Level with your ghost');
  expect(look(30, 340)).toEqual({ behindS: -4, beyond: false, aheadM: -40 });
  expect(ghostNote(look(30, 340))).toBe('4 s ahead of your ghost');
  expect(ghostNote(look(95, 300))).toBe('1:05 min behind your ghost');
});

it("doesn't flicker between two seconds", () => {
  const look = watch();
  const seen = [20, 20.4, 20.6, 20.45, 20.7, 20.8, 20.6, 20.4].map((t) => look(t, 200)!.behindS);
  expect(seen).toEqual([0, 0, 0, 0, 0, 1, 1, 1]);
});

it('says nothing wrong where the ghost has ended', () => {
  const look = watch();
  // Its ride is over, but it was here once: that still compares.
  expect(look(110, 900)).toEqual({ behindS: 20, beyond: false, aheadM: null });
  expect(ghostNote(look(120, 1001))).toBe('Farther than your ghost got');
  expect(ghostNote(look(134, 1100))).toBe('Farther than your ghost got');
  expect(ghostNote(look(136, 1120))).toBeNull();
});

it('gets past an end that the ghost still has to reach', () => {
  const look = watch();
  expect(ghostNote(look(80, 1010))).toBe('Farther than your ghost got');
  expect(look(80, 1010)!.aheadM).toBe(-210);
});

it('is of one ride', () => {
  const look = watch();
  expect(look(20, 200, 'another')).toBeNull();
  expect(look(20, 200, null)).toBeNull();
  expect(look(null, 200)).toBeNull();
});

it('finds the ghosts to choose from, and the chosen one', () => {
  const ride = (ride_id: string, more: Partial<GhostRide> = {}): GhostRide => ({
    ...{ ride_id, profile_id: 'anna', started_at: '2026-12-27T18:30:00', duration_s: 700 },
    ...{ distance_m: 4200, lap_s: null, best: false, ...more },
  });
  const rides = [ride('a', { best: true, lap_s: 754.4 }), ride('b'), ride('c', { profile_id: 'tom' })];
  const list = { route_id: 'loop', rides };
  const annas = ghostsFor(list, route, 'anna');
  expect(annas.map(({ ride_id }) => ride_id)).toEqual(['a', 'b']);
  expect(ghostsFor(list, { ...route, id: 'other' }, 'anna')).toEqual([]);
  expect(ghostsFor(list, null, 'anna')).toEqual([]);
  expect(ghostsFor(list, route, null)).toEqual([]);
  expect(chosenGhost('off', annas)).toBeNull();
  expect(chosenGhost('best', annas)?.ride_id).toBe('a');
  expect(chosenGhost('b', annas)?.ride_id).toBe('b');
  expect(chosenGhost('gone', annas)?.ride_id).toBe('a');
  expect(ghostFigures(annas[0]!, true)).toBe('First lap in 12:34');
  expect(ghostFigures(annas[1]!, true)).toBe('4.20 km in 11:40');
});

it('compares two rides to the end of a road, and lets that stand when one rides on', () => {
  const road = { ...route, is_loop: false, total_distance_m: 900 };
  const look = watch(road);
  expect(ghostNote(look(95, 899))).toBe('5 s behind your ghost');
  expect(ghostNote(look(95.2, 901))).toBe('5 s behind your ghost');
  expect(look(125, 1200)).toEqual({ behindS: 5, beyond: false, aheadM: null });
  // The ghost still on its way is as far back as it is on the road.
  const ahead = watch(road);
  ahead(80, 899);
  expect(ahead(85, 1000)).toEqual({ behindS: -10, beyond: false, aheadM: -50 });
});
