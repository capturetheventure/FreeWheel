import { expect, it } from 'vitest';
import type { DiscoveredDevice, SensorDiscovered } from '../net/protocol';
import { FORGOTTEN_MS, Losses, needsRider, REST_AFTER_MS, Rest, SEEN_FIRST_MS } from './rest';
import type { AppState } from './model';

const RIDING = { held: false, marked: false };
/** In steps, as the page takes them. */
function pass(rest: Rest, ms: number, occasion = RIDING): void {
  for (let t = 0; t < ms; t += 250) rest.update(250, occasion);
}

function seenOnce(): Rest {
  const rest = new Rest();
  pass(rest, SEEN_FIRST_MS);
  return rest;
}

it('lets the buttons be seen for a while before they fade for the first time', () => {
  const rest = new Rest();
  pass(rest, SEEN_FIRST_MS - 250);
  expect(rest.resting).toBe(false);
  pass(rest, 250);
  expect(rest.resting).toBe(true);
  rest.begin(); // the next ride, maybe somebody else's
  pass(rest, REST_AFTER_MS);
  expect(rest.resting).toBe(false);
});

it('brings them back at once, for four seconds after the last sign of life', () => {
  const rest = seenOnce();
  const changes: boolean[] = [];
  rest.onChange((resting) => changes.push(resting));
  rest.wake();
  expect(changes).toEqual([false]);
  pass(rest, REST_AFTER_MS - 250);
  rest.wake();
  pass(rest, REST_AFTER_MS - 250);
  expect(rest.resting).toBe(false);
  pass(rest, 250);
  expect(changes).toEqual([false, true]);
});

it('never fades them while something holds them, however long', () => {
  const rest = seenOnce();
  rest.update(250, { held: true, marked: false });
  expect(rest.resting).toBe(false);
  pass(rest, 60_000, { held: true, marked: false });
  expect(rest.resting).toBe(false);
  pass(rest, REST_AFTER_MS - 250);
  expect(rest.resting).toBe(false);
  pass(rest, 250);
  expect(rest.resting).toBe(true);
});

it('leaves time to go on from a marked button, and forgets it at last', () => {
  const rest = seenOnce();
  rest.wake();
  pass(rest, FORGOTTEN_MS - 250, { held: false, marked: true });
  expect(rest.resting).toBe(false);
  pass(rest, 250, { held: false, marked: true });
  expect(rest.resting).toBe(true);
});

it('misses only a device that was there during the ride', () => {
  const device = (id: string, state: DiscoveredDevice['state'], roles = ['heart_rate']) =>
    ({ id, state, active_roles: roles }) as DiscoveredDevice;
  const sensors = (...devices: DiscoveredDevice[]): SensorDiscovered => ({
    ...{ scanning: false, remembered: true, devices },
  });
  const losses = new Losses();
  const missing = (...devices: DiscoveredDevice[]) =>
    losses.of(sensors(...devices)).map(({ id }) => id);
  expect(losses.of(null)).toEqual([]);
  expect(missing(device('strap', 'reconnecting'), device('trainer', 'connected'))).toEqual([]);
  expect(missing(device('strap', 'reconnecting'), device('trainer', 'reconnecting'))).toEqual(['trainer']);
  expect(missing(device('trainer', 'available', []))).toEqual([]); // the rider let go of it
  losses.accept({ id: 'trainer' });
  expect(missing(device('trainer', 'failed'))).toEqual([]);
  expect(missing(device('trainer', 'connected'))).toEqual([]);
  expect(missing(device('trainer', 'failed'))).toEqual(['trainer']);
});

it('knows when the rider is needed', () => {
  const trainer = { controllable: true, holds_power: true, control: 'granted', erg_watts: null, erg_applied_watts: null };
  const needed = (change: object = {}) =>
    needsRider({
      ...{ connection: { state: 'connected' }, session: 'riding', panel: null, notices: {}, workout: null },
      ...{ trainer, resistance: { mode: 'course', watts: 150 }, ...change },
    } as unknown as AppState);
  expect(needed()).toBe(false);
  expect(needed({ session: 'paused' })).toBe(true);
  expect(needed({ panel: 'settings' })).toBe(true);
  expect(needed({ connection: { state: 'connecting' } })).toBe(true);
  expect(needed({ notices: { resistance: 'No.' } })).toBe(true);
  expect(needed({ notices: { devices: 'No.' } })).toBe(false); // the panel says so
  expect(needed({ trainer: { ...trainer, control: 'blocked', controllable: false } })).toBe(true);
  const erg = { mode: 'erg', watts: 900 };
  expect(needed({ resistance: erg })).toBe(false);
  expect(needed({ resistance: erg, trainer: { ...trainer, controllable: false } })).toBe(true);
  const limited = { ...trainer, erg_watts: 900, erg_applied_watts: 800 };
  expect(needed({ resistance: erg, trainer: limited })).toBe(true);
  expect(needed({ trainer: { ...trainer, controllable: false } })).toBe(false); // it was so from the start
});
