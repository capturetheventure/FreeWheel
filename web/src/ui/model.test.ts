import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STAND_IN_ROUTE_ID } from '../net/freeRideWorld';
import { parseProfile } from '../net/protocol';
import type {
  ClientCommand,
  ErrorCode,
  DiscoveredDevice,
  Ride,
  ServerMessage,
  SessionSummary,
  TelemetryState,
  TrainerState,
  WorkoutInfo,
  WorkoutState,
} from '../net/protocol';
import { SourceEvents, type TelemetrySource } from '../net/source';
import { createDemoRoute } from '../route/demoRoute';
import { AppModel, sectionsOf } from './model';
import type { Store } from './settings';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function memoryStore(): Store {
  const values = new Map<string, string>();
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v) };
}

function setup(store = memoryStore()) {
  const events = new SourceEvents();
  const sent: ClientCommand[] = [];
  const source: TelemetrySource = {
    kind: 'bridge',
    get status() {
      return events.status;
    },
    start() {},
    stop() {},
    send(command) {
      if (events.status.state !== 'connected') return false;
      sent.push(command);
      return true;
    },
    onMessage: events.onMessage.bind(events),
    onStatus: events.onStatus.bind(events),
  };
  const saved: [name: string, content: Uint8Array][] = [];
  const model = new AppModel(source, store, undefined, (...file) => void saved.push(file));
  const emit = <T extends ServerMessage['type']>(
    type: T,
    data: Extract<ServerMessage, { type: T }>['data'],
  ) => events.emit({ type, v: 1, ts: 0, data } as ServerMessage);
  const telemetry = (change: Partial<TelemetryState> = {}) =>
    emit('telemetry.state', {
      power_w: 200,
      cadence_rpm: 90,
      speed_mps: 10,
      hr_bpm: 140,
      distance_m: 0,
      gradient_pct: 2,
      timestamp_ms: 0,
      route_position_m: null,
      session_state: 'not_started',
      session_elapsed_s: null,
      auto_paused: false,
      ride_id: null,
      profile_id: null,
      ...change,
    });
  const trainerState = (change: Partial<TrainerState> = {}) =>
    emit('trainer.state', {
      controllable: true,
      mode: 'sim',
      erg_watts: null,
      erg_applied_watts: null,
      erg_min_watts: 0,
      erg_max_watts: 800,
      gear: 12,
      gear_count: 24,
      gear_ratio: 2.4,
      model: null,
      firmware: null,
      control: 'granted',
      road: 'gradient',
      holds_power: true,
      problem: null,
      ...change,
    });
  /** The trainer has accepted a target. */
  const holds = (watts: number, applied = watts) =>
    trainerState({ mode: 'erg', erg_watts: watts, erg_applied_watts: applied });
  const connect = () => events.setStatus({ state: 'connected' });
  const drop = () => events.setStatus({ state: 'disconnected', retryAt: 0 });
  const refuse = (ref_type: ClientCommand['type'], code: ErrorCode = 'not_ready') =>
    emit('error', { code, message: 'No.', ref_type });
  const lastData = () => {
    const last = sent.at(-1);
    return last && 'data' in last ? last.data : undefined;
  };
  const types = () => sent.map((c) => c.type);
  connect();
  return {
    ...{ model, saved, sent, lastData, types, emit, telemetry, connect, drop, refuse },
    ...{ trainerState, holds },
  };
}

const trainer: DiscoveredDevice = {
  id: 't',
  name: 'T',
  kind: 'trainer',
  rssi: null,
  connected: true,
  services: [],
  state: 'connected',
  error: null,
  roles: ['trainer'],
  active_roles: ['trainer'],
  measures: [],
  quiet: false,
  note: null,
};
const withTrainer = { scanning: false, remembered: true, devices: [trainer] };
const summary: SessionSummary = {
  label: null,
  profile_id: null,
  rider_name: null,
  duration_s: 60,
  distance_m: 500,
  avg_power_w: 200,
  max_power_w: 300,
  avg_hr_bpm: null,
  avg_cadence_rpm: null,
  energy_kj: 12,
  elevation_gain_m: null,
  file_path: '/a.fit',
  save_error: null,
  ride_id: null,
  workout: null,
  efforts: [],
};

it('knows the climbs under way only while the bridge is there', () => {
  const { model, emit, connect, drop } = setup();
  expect(model.state.efforts).toBeNull();
  const efforts = { under_way: [], finished: [], climb_bests_s: [null], lap_best_s: 900 };
  emit('efforts.state', efforts);
  emit('records.list', { laps: [{ route_id: 'r', profile_id: 'p', time_s: 900 }] });
  expect(model.state.efforts).toEqual(efforts);
  drop();
  expect(model.state.efforts).toBeNull();
  connect();
  expect(model.state.bestLaps).toHaveLength(1);
});

it('offers a ghost once there is a ride to choose, and compares with the one that rides along', () => {
  const { model, emit, telemetry, lastData, drop } = setup();
  const route = { ...createDemoRoute(), id: 'loop' };
  emit('route.loaded', route);
  emit('profiles.list', { profiles: [parseProfile({ id: 'anna', name: 'Anna', rider_mass_kg: 60, bike_mass_kg: 8, ftp_w: 200 })] });
  if (model.state.riders!.activeId === null) model.chooseRider('anna');
  expect(model.state.rider.ghost).toBe('best');
  model.open('ghosts');
  expect(model.state.panel).toBeNull();
  const ride = { ride_id: 'a', profile_id: 'anna', started_at: '', duration_s: 90, distance_m: 900, lap_s: null, best: true };
  emit('ghosts.list', { route_id: 'loop', rides: [ride] });
  model.open('ghosts');
  expect(model.state.panel).toBe('ghosts');
  model.chooseGhost('a');
  expect(model.state.panel).toBeNull();
  vi.advanceTimersByTime(1000);
  expect(lastData()).toEqual({ profile_id: 'anna', ghost: 'a' });

  const seconds = Array.from({ length: 91 }, (_, s) => s);
  const track = { distance_m: seconds.map((s) => s * 10), cadence_rpm: seconds, power_w: seconds };
  emit('ghost.loaded', { for_ride: 'now', ghost: { ride_id: 'a', started_at: '', ...track } });
  const riding = { session_state: 'riding', ride_id: 'now', profile_id: 'anna' } as const;
  telemetry({ ...riding, session_elapsed_s: 40, distance_m: 300, route_position_m: 300 });
  expect(model.state.ghost).toEqual({ behindS: 10, beyond: false, aheadM: 100 });
  drop();
  expect(model.state.ghost).toBeNull();
});

it('follows the bridge, not its own buttons', () => {
  const { model, sent, telemetry } = setup();
  model.setRider({ riderKg: 82, bikeKg: 9, ftpW: 240 });
  model.startRide();
  expect(sent.at(-1)).toEqual({
    type: 'session.start',
    data: { rider_mass_kg: 82, bike_mass_kg: 9 },
  });
  expect(model.state.session).toBe('not_started');
  telemetry({ session_state: 'riding' });
  expect(model.state.session).toBe('riding');
  model.togglePause();
  expect(sent.at(-1)?.type).toBe('session.pause');
  telemetry({ session_state: 'paused' });
  model.togglePause();
  expect(sent.at(-1)?.type).toBe('session.resume');
});

it('remembers the rider in the browser', () => {
  const store = memoryStore();
  setup(store).model.setRider({ riderKg: 61.5, bikeKg: 7, ftpW: 240 });
  expect(setup(store).model.state.rider).toMatchObject({ riderKg: 61.5, bikeKg: 7, ftpW: 240 });
});

it('refreshes the numbers slowly but the state of the ride at once', () => {
  const { model, telemetry } = setup();
  telemetry({ power_w: 100 });
  const listener = vi.fn();
  model.subscribe(listener);
  telemetry({ power_w: 110 });
  expect(listener).not.toHaveBeenCalled();
  telemetry({ power_w: 120, session_state: 'riding' });
  expect(model.state).toMatchObject({ session: 'riding', telemetry: { power_w: 120 } });
  vi.advanceTimersByTime(200);
  // The distance is news; the power has a second to be read, and is then an average.
  telemetry({ power_w: 130, session_state: 'riding', timestamp_ms: 200, distance_m: 2 });
  expect(model.state.telemetry).toMatchObject({ power_w: 120, distance_m: 2 });
  vi.advanceTimersByTime(800);
  telemetry({ power_w: 140, session_state: 'riding', timestamp_ms: 1000 });
  expect(model.state.telemetry?.power_w).toBe(130);
});

it('shows the summary until the next ride, whoever starts it', () => {
  const { model, emit, telemetry } = setup();
  telemetry({ session_state: 'riding' });
  model.open('stop');
  emit('session.summary', summary);
  telemetry({ session_state: 'riding' }); // sent just before the end
  expect(model.state).toMatchObject({ session: 'not_started', summary, panel: null });
  vi.advanceTimersByTime(1000);
  telemetry();
  expect(model.state.summary).toBe(summary);
  telemetry({ session_state: 'riding' });
  expect(model.state).toMatchObject({ session: 'riding', summary: null });
});

it('keeps the ride but not its numbers when the connection drops', () => {
  const { model, telemetry, drop, connect } = setup();
  telemetry({ session_state: 'riding' });
  drop();
  expect(model.state).toMatchObject({ session: 'riding', telemetry: null });
  connect();
  telemetry({ session_state: 'riding' });
  expect(model.state).toMatchObject({ session: 'riding', missedEnd: false });
  drop();
  connect();
  telemetry();
  expect(model.state).toMatchObject({ session: 'not_started', missedEnd: true });
});

it('needs a trainer that obeys for ERG', () => {
  const { model, emit, trainerState, sent, lastData } = setup();
  trainerState({ controllable: false });
  model.holdPower();
  expect(sent).toEqual([]);
  expect(model.state.notices.resistance).toContain('smart trainer');
  emit('sensor.discovered', withTrainer);
  model.holdPower();
  expect(model.state.notices.resistance).toContain('can’t be controlled');
  expect(model.state.resistance.mode).toBe('course');
  trainerState();
  model.holdPower();
  expect(lastData()).toEqual({ mode: 'erg', erg_watts: 150 });
  expect(model.state).toMatchObject({ resistance: { mode: 'erg' }, notices: {} });
});

it('says why there is no ERG with a trainer that can’t hold a power', () => {
  const { model, emit, trainerState, sent } = setup();
  emit('sensor.discovered', withTrainer);
  trainerState({ road: 'level', holds_power: false });
  model.holdPower();
  expect(model.state.notices.resistance).toContain('can’t hold a power');
  trainerState({ controllable: false, control: 'unsupported', problem: 'It only measures.' });
  model.holdPower();
  expect(model.state.notices.resistance).toContain('This one only measures');
  expect(sent).toEqual([]);
});

it('goes back to what is in force when the trainer refuses', () => {
  const { model, trainerState, holds, refuse } = setup();
  trainerState();
  model.holdPower();
  refuse('control.set_resistance');
  expect(model.state).toMatchObject({
    resistance: { mode: 'course' },
    notices: { resistance: 'No.' },
  });
  model.holdPower();
  holds(150);
  model.changeTarget(5);
  vi.advanceTimersByTime(1000);
  refuse('control.set_resistance');
  expect(model.state.resistance).toEqual({ mode: 'erg', watts: 150 });
});

it('sends where the target ends up, not every press', () => {
  const { model, trainerState, holds, sent, lastData } = setup();
  trainerState();
  model.holdPower();
  for (let i = 0; i < 3; i++) model.changeTarget(5);
  holds(150); // the answer to the first request must not undo the presses
  for (let i = 0; i < 3; i++) model.shift(1);
  expect(model.state.resistance.watts).toBe(180);
  expect(sent).toHaveLength(1);
  vi.advanceTimersByTime(500);
  expect(sent).toHaveLength(2);
  expect(lastData()).toEqual({ mode: 'erg', erg_watts: 180 });
});

it('shows what the trainer does, whoever told it to', () => {
  const { model, holds, trainerState } = setup();
  holds(230);
  expect(model.state.resistance).toEqual({ mode: 'erg', watts: 230 });
  holds(900, 800);
  expect(model.state.resistance.watts).toBe(800);
  trainerState();
  expect(model.state.resistance).toEqual({ mode: 'course', watts: 800 });
});

it('gives up on an answer that never comes', () => {
  const { model, trainerState } = setup();
  trainerState();
  model.holdPower();
  vi.advanceTimersByTime(10_000);
  expect(model.state.resistance.mode).toBe('course');
});

it('stays within the trainer’s range', () => {
  const { model, holds, lastData, sent } = setup();
  holds(800);
  model.changeTarget(5);
  vi.advanceTimersByTime(1000);
  expect(sent).toHaveLength(0);
  model.changeTarget(-5);
  vi.advanceTimersByTime(1000);
  expect(lastData()).toEqual({ mode: 'erg', erg_watts: 795 });
});

it('shifts gears on the road and the target in ERG', () => {
  const { model, sent, trainerState, holds, lastData, emit } = setup();
  emit('route.loaded', createDemoRoute());
  trainerState();
  model.shift(1);
  model.adjust(-1);
  expect(sent).toEqual([
    { type: 'control.shift', data: { steps: 1 } },
    { type: 'control.shift', data: { steps: -1 } },
  ]);
  holds(200);
  model.adjust(-1);
  vi.advanceTimersByTime(1000);
  expect(lastData()).toEqual({ mode: 'erg', erg_watts: 195 });
});

it('leaves the trainer to the bridge before and after a ride', () => {
  const { model, sent, telemetry, trainerState, holds } = setup();
  trainerState();
  model.startRide();
  telemetry({ session_state: 'riding' });
  model.holdPower();
  holds(150);
  model.changeTarget(5); // not sent yet
  model.stopRide(true);
  vi.advanceTimersByTime(1000);
  expect(sent.map((command) => command.type)).toEqual([
    'session.start',
    'control.set_resistance',
    'session.stop',
  ]);
  trainerState();
  expect(model.state.resistance.mode).toBe('course');
});

it('does not take ERG for in force when the ride ends before the answer', () => {
  const { model, telemetry, trainerState } = setup();
  trainerState();
  telemetry({ session_state: 'riding' });
  model.holdPower();
  model.stopRide(true);
  expect(model.state.resistance.mode).toBe('course');
});

it('starts from the latest target next time', () => {
  const store = memoryStore();
  setup(store).holds(215);
  const later = setup(store);
  later.trainerState();
  later.model.holdPower();
  expect(later.lastData()).toEqual({ mode: 'erg', erg_watts: 215 });
});

it('passes the remote’s buttons on until told not to', () => {
  const { model, emit } = setup();
  const heard: [string, boolean][] = [];
  const stop = model.onButton((...what) => heard.push(what));
  emit('remote.button', { button: 'select', pressed: true });
  emit('remote.button', { button: 'steer_left', pressed: false });
  stop();
  emit('remote.button', { button: 'back', pressed: true });
  expect(heard).toEqual([['select', true], ['steer_left', false]]);
});

it('sets the gradient only in a free ride', () => {
  const { model, emit, sent, lastData, telemetry } = setup();
  emit('route.loaded', { ...createDemoRoute(), id: STAND_IN_ROUTE_ID });
  expect(model.state.route).toBeNull();
  telemetry({ gradient_pct: 2 });
  model.changeGradient(0.5);
  model.changeGradient(0.5);
  expect(lastData()).toEqual({ mode: 'sim', gradient_pct: 3 });
  emit('route.loaded', createDemoRoute());
  model.changeGradient(0.5);
  expect(sent).toHaveLength(2);
});

it('scans while the devices panel is open, across a reconnect', () => {
  const { model, types, emit, drop, connect } = setup();
  model.open('devices');
  expect(types()).toEqual(['control.start_scan']);
  drop();
  connect();
  expect(types()).toEqual(['control.start_scan', 'control.start_scan']);
  emit('sensor.discovered', { ...withTrainer, scanning: true });
  model.open(null);
  expect(types().at(-1)).toBe('control.stop_scan');
});

it('puts problems where they belong and skips the ones telemetry settles', () => {
  const { model, refuse } = setup();
  refuse('control.start_scan');
  refuse('control.connect_device');
  refuse('session.start', 'internal');
  refuse('session.pause');
  refuse('session.stop');
  expect(model.state.notices).toEqual({ scan: 'No.', devices: 'No.', start: 'No.' });
});

const ride: Ride = {
  id: '2026-12-27_18-30-00',
  started_at: '2026-12-27T18:30:00+01:00',
  label: 'Tuesday',
  profile_id: null,
  rider_name: null,
  route_name: 'Loop',
  workout: null,
  duration_s: 60,
  distance_m: 500,
  avg_power_w: 200,
  max_power_w: 300,
  avg_hr_bpm: null,
  avg_cadence_rpm: null,
  energy_kj: 12,
  elevation_gain_m: null,
  file_path: '/a.fit',
  screenshots: [],
  efforts: [],
};
it('shows the summary of a ride that ended while disconnected', () => {
  const { model, emit, telemetry, connect, drop, lastData } = setup();
  telemetry({ session_state: 'riding', ride_id: ride.id });
  drop();
  connect();
  telemetry();
  expect(lastData()).toEqual({ limit: 20 });
  expect(model.state.missedEnd).toBe(false); // not known yet
  emit('rides.list', { rides: [ride], has_more: false, before: null, profile_id: null });
  expect(model.state.summary).toMatchObject({ label: 'Tuesday', file_path: '/a.fit' });
  expect(model.state).toMatchObject({ ride, fromList: false, missedEnd: false });
});

it('says so if that ride was not saved', () => {
  const { model, emit, telemetry, connect, drop } = setup();
  telemetry({ session_state: 'riding', ride_id: 'another' });
  drop();
  connect();
  telemetry();
  emit('rides.list', { rides: [ride], has_more: false, before: null, profile_id: null });
  expect(model.state.summary).toBeNull();
  expect(model.state.missedEnd).toBe(true);
});

it('follows the ride on the summary and in the list', () => {
  const { model, emit } = setup();
  emit('session.summary', { ...summary, ride_id: ride.id });
  expect(model.state.ride).toBeNull();
  emit('rides.updated', ride);
  model.open('rides');
  emit('rides.list', { rides: [ride], has_more: false, before: null, profile_id: null });
  const screenshots: Ride['screenshots'] = [{ moment: 'finish', file_path: '/a.finish.jpg' }];
  emit('rides.updated', { ...ride, screenshots });
  expect(model.state.ride?.screenshots).toEqual(screenshots);
  expect(model.state.rides?.list[0]?.screenshots).toEqual(screenshots);
  // Some other ride.
  const older = { ...ride, id: '2026-12-01_18-30-00' };
  emit('rides.updated', older);
  expect(model.state.ride?.id).toBe(ride.id);
  expect(model.state.rides?.list.map((r) => r.id)).toEqual([ride.id, older.id]);
});

it('names the ride once it is saved, or says why not', () => {
  const { model, emit, lastData, sent, refuse } = setup();
  emit('session.summary', { ...summary, ride_id: ride.id });
  model.nameRide('Too early');
  expect(sent.map(({ type }) => type)).not.toContain('rides.set_label');
  emit('rides.updated', ride);
  model.nameRide('  With Robin ');
  expect(lastData()).toEqual({ ride_id: ride.id, label: 'With Robin' });
  expect(model.state.summary?.label).not.toBe('With Robin'); // the bridge has it first
  emit('rides.updated', { ...ride, label: 'With Robin' });
  expect(model.state.summary?.label).toBe('With Robin');
  model.nameRide(' ');
  expect(lastData()).toEqual({ ride_id: ride.id, label: null });
  refuse('rides.set_label', 'unknown_type');
  expect(model.state.notices.name).toContain('older');
  model.dismissSummary();
  expect(model.state.notices.name).toBeUndefined();
});

it('pages through past rides and goes back to them', () => {
  const { model, emit, lastData } = setup();
  const older = { ...ride, id: '2026-12-01_18-30-00' };
  model.open('rides');
  emit('rides.list', { rides: [ride], has_more: true, before: null, profile_id: null });
  model.loadOlderRides();
  expect(lastData()).toEqual({ limit: 20, before: ride.id });
  emit('rides.list', { rides: [older], has_more: false, before: ride.id, profile_id: null });
  expect(model.state.rides).toEqual({ list: [ride, older], hasMore: false });

  model.viewRide(older);
  expect(model.state).toMatchObject({ panel: null, fromList: true, ride: older });
  model.loadPicture('start');
  expect(lastData()).toEqual({ ride_id: older.id, moment: 'start' });
  emit('rides.screenshot', { ride_id: ride.id, moment: 'start', image: 'b3RoZXI=' });
  expect(model.state.pictures).toEqual({}); // of a ride no longer shown
  emit('rides.screenshot', { ride_id: older.id, moment: 'start', image: 'AAAA' });
  expect(model.state.pictures.start).toBe('data:image/jpeg;base64,AAAA');
  model.dismissSummary();
  expect(model.state).toMatchObject({ panel: 'rides', summary: null, pictures: {} });
});

describe('downloading a ride', () => {
  const file = { ride_id: ride.id, file_name: `${ride.id}.fit`, content: btoa('\x0e\xff.FIT') };

  it('saves the file under its name, byte for byte', () => {
    const { model, emit, saved, sent, lastData } = setup();
    model.downloadRide(ride.id);
    expect(lastData()).toEqual({ ride_id: ride.id });
    const before = sent.length;
    model.downloadRide('another'); // one at a time
    expect(sent).toHaveLength(before);
    emit('rides.file', { ...file, ride_id: 'another' }); // nobody asked
    expect(saved).toEqual([]);
    emit('rides.file', file);
    expect(saved).toEqual([[file.file_name, Uint8Array.of(14, 255, 46, 70, 73, 84)]]);
    expect(model.state.download).toBeNull();
  });

  it('says at the ride what went wrong, until the rider moves on', () => {
    const { model, emit, refuse, saved } = setup();
    model.downloadRide(ride.id);
    refuse('rides.get_file');
    expect(model.state.download).toEqual({ rideId: ride.id, problem: 'No.' });
    model.open('rides');
    expect(model.state.download).toBeNull();
    model.downloadRide(ride.id);
    refuse('rides.get_file', 'unknown_type');
    expect(model.state.download?.problem).toContain('older');
    model.downloadRide(ride.id); // tries again
    expect(model.state.download?.problem).toBeNull();
    emit('rides.file', { ...file, content: '%' });
    expect(model.state.download?.problem).toContain('damaged');
    expect(saved).toEqual([]);
  });

  it('does not wait for a bridge that is gone', () => {
    const { model, drop } = setup();
    model.downloadRide(ride.id);
    drop();
    expect(model.state.download?.problem).toContain('lost');
    model.downloadRide(ride.id);
    expect(model.state.download?.problem).toContain('isn’t connected');
  });
});

const road = (id: string, source: 'standard' | 'own' = 'standard') => ({
  ...{ id, name: id, description: null, source, total_distance_m: 1000, is_loop: true },
  biome: 'countryside' as const,
  ...{ climbing_m: 10, steepest_pct: 2, profile: [0, 10, 0] },
});
const routes = (selected: string | null) => ({ routes: [road('a'), road('b')], selected });

it('offers in the settings what makes sense at the moment', () => {
  const { model, telemetry } = setup();
  telemetry();
  expect(sectionsOf(model.state)).toEqual(['riding', 'picture', 'camera']);
  model.openSettings('now');
  expect(model.state.panel).toBeNull();
  model.openSettings('camera');
  expect(model.state).toMatchObject({ panel: 'settings', settings: 'camera' });
  telemetry({ session_state: 'paused' });
  expect(sectionsOf(model.state)).toEqual(['now', 'riding', 'picture', 'camera']);
  model.openSettings('now'); // from one section to another
  expect(model.state).toMatchObject({ panel: 'settings', settings: 'now' });
});

it('changes the route once the bridge has, and says so if it does not', () => {
  const { model, emit, lastData, types, refuse } = setup();
  model.open('routes');
  expect(model.state.panel).toBeNull(); // a bridge that knows no list of routes
  emit('routes.list', routes('a'));
  model.open('routes');
  expect([model.state.panel, types().at(-1)]).toEqual(['routes', 'routes.get_list']);
  emit('routes.list', routes('a'));
  model.chooseRoute('b');
  expect(lastData()).toEqual({ route_id: 'b' });
  expect(model.state.choosingRoute).toEqual({ id: 'b' });
  refuse('routes.select');
  expect(model.state).toMatchObject({ panel: 'routes', notices: { routes: 'No.' }, choosingRoute: null });
  model.chooseRoute(null);
  expect(model.state.notices.routes).toBeUndefined();
  emit('routes.list', routes('a')); // somebody else's change
  expect(model.state.panel).toBe('routes');
  emit('routes.list', routes(null));
  expect(model.state.panel).toBeNull();
});

it('looks around on a route of the list once it has been chosen and loaded', () => {
  const { model, emit, telemetry, lastData, refuse } = setup();
  const loaded = (id: string) =>
    emit('route.loaded', { id, name: id, total_distance_m: 1000, is_loop: true, biome: null, points: [] } as never);
  telemetry();
  loaded('a');
  emit('routes.list', routes('a'));
  model.open('routes');
  model.lookAround('b');
  expect(lastData()).toEqual({ route_id: 'b' });
  telemetry();
  expect(model.state.testing).toBe(false); // still the road of the other one
  emit('routes.list', routes('b'));
  telemetry();
  expect(model.state.testing).toBe(false);
  loaded('b');
  telemetry();
  expect(model.state).toMatchObject({ testing: true, panel: null });
  model.leaveTest();
  model.lookAround('a');
  refuse('routes.select');
  telemetry();
  expect(model.state.testing).toBe(false);
  model.lookAround('b'); // it is there already
  expect(model.state.testing).toBe(true);
});

it('offers no routes during a ride', () => {
  const { model, emit, telemetry } = setup();
  emit('routes.list', routes('a'));
  model.open('routes');
  telemetry({ session_state: 'riding' });
  expect(model.state.panel).toBeNull();
  model.open('routes');
  expect(model.state.panel).toBeNull();
});

const file = (bytes: Uint8Array<ArrayBuffer>, name = 'My way.gpx') => ({
  name,
  size: bytes.length,
  arrayBuffer: () => Promise.resolve(bytes.buffer),
});

it('sends a file as it is and shows which route it became', async () => {
  const { model, emit, lastData } = setup();
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
  const sending = model.addRoute(file(bytes));
  expect(model.state.addingRoute).toBe(true);
  await sending;
  const { file_name, content } = lastData() as { file_name: string; content: string };
  expect(file_name).toBe('My way.gpx');
  expect(Buffer.from(content, 'base64').equals(bytes)).toBe(true);
  emit('routes.added', { route_id: 'own:x', already_there: false });
  expect(model.state).toMatchObject({
    addingRoute: false,
    addedRoute: { id: 'own:x', alreadyThere: false },
  });
});

it('asks for a landscape, for a route and with a file', async () => {
  const { model, emit, lastData, types, refuse } = setup();
  emit('routes.list', routes('a'));
  model.open('routes');
  model.setLandscape('b', 'outback');
  expect([types().at(-1), lastData()]).toEqual(['routes.set_biome', { route_id: 'b', biome: 'outback' }]);
  refuse('routes.set_biome');
  expect(model.state.notices.routes).toBe('No.');
  model.setLandscape('b', null);
  expect(model.state.notices.routes).toBeUndefined();
  expect(lastData()).toEqual({ route_id: 'b', biome: null });
  await model.addRoute(file(new Uint8Array(1)), 'outback');
  expect(lastData()).toMatchObject({ biome: 'outback' });
  await model.addRoute(file(new Uint8Array(1)));
  expect(lastData()).not.toHaveProperty('biome');
});

it('never leaves the adding of a file hanging', async () => {
  const { model, sent, drop, connect, refuse } = setup();
  await model.addRoute({ ...file(new Uint8Array(1)), size: 11 * 1024 * 1024 });
  expect(sent).toEqual([]);
  expect(model.state.notices.routes).toContain('10 MB');
  await model.addRoute({ ...file(new Uint8Array(1)), arrayBuffer: () => Promise.reject(new Error()) });
  expect(model.state.addingRoute).toBe(false);
  await model.addRoute(file(new Uint8Array(1)));
  refuse('routes.add');
  expect(model.state).toMatchObject({ addingRoute: false, notices: { routes: 'No.' } });
  await model.addRoute(file(new Uint8Array(1)));
  drop();
  expect(model.state.addingRoute).toBe(false);
  expect(model.state.notices.routes).toContain('connection was lost');
  await model.addRoute(file(new Uint8Array(1)));
  expect(model.state.notices.routes).toContain('isn’t connected');
  connect();
});

describe('testing the route', () => {
  function ready() {
    const ui = setup();
    ui.emit('route.loaded', createDemoRoute());
    ui.telemetry();
    return ui;
  }

  it('sends nothing at all until it is left', async () => {
    const { model, sent, emit, trainerState } = ready();
    trainerState();
    model.toggleErg();
    model.changeTarget(5); // still waiting to be sent when the test begins
    model.testRoute();
    expect(model.state.testing).toBe(true);
    sent.length = 0;

    model.shift(1);
    model.adjust(-1);
    model.changeGradient(1);
    model.changeTarget(20);
    model.toggleErg();
    model.followCourse();
    model.togglePause();
    model.stopRide(true);
    model.chooseRoute(null);
    model.removeRoute('x');
    await model.addRoute(new File(['x'], 'x.gpx'));
    model.startScan();
    for (const panel of ['devices', 'stop', 'rides', 'routes'] as const) {
      model.open(panel);
      expect(model.state.panel).toBeNull();
    }
    model.openSettings('riding'); // there is nothing to ride with
    expect(model.state.panel).toBeNull();
    model.openSettings('picture');
    expect(model.state.panel).toBe('settings');
    emit('remote.button', { button: 'up', pressed: true });
    vi.advanceTimersByTime(20_000);
    expect(sent).toEqual([]);

    model.leaveTest();
    expect(model.state).toMatchObject({ testing: false, panel: null, choosingRoute: null });
    model.startScan();
    expect(sent).toHaveLength(1);
  });

  it('stops a scan before it begins', () => {
    const { model, emit, types } = ready();
    model.open('devices');
    emit('sensor.discovered', { ...withTrainer, scanning: true });
    model.testRoute();
    expect(types().at(-1)).toBe('control.stop_scan');
    expect(model.state).toMatchObject({ testing: true, panel: null });
  });

  it('is only for a connected window with a course, no ride and no summary', () => {
    const refused = (change: (ui: ReturnType<typeof ready>) => void) => {
      const ui = ready();
      change(ui);
      ui.model.testRoute();
      return !ui.model.state.testing;
    };
    expect(refused((ui) => ui.drop())).toBe(true);
    expect(refused((ui) => ui.telemetry({ session_state: 'paused' }))).toBe(true);
    expect(refused((ui) => ui.emit('session.summary', summary))).toBe(true);
    const free = { ...createDemoRoute(), id: STAND_IN_ROUTE_ID };
    expect(refused((ui) => ui.emit('route.loaded', free))).toBe(true);
    expect(refused(() => {})).toBe(false);
  });

  it('ends when a ride starts, here or in another window, or the course goes', () => {
    const here = ready();
    here.model.testRoute();
    here.model.startRide();
    expect(here.model.state.testing).toBe(false);
    expect(here.sent.at(-1)?.type).toBe('session.start');

    const elsewhere = ready();
    elsewhere.model.testRoute();
    elsewhere.telemetry({ session_state: 'riding' });
    expect(elsewhere.model.state).toMatchObject({ testing: false, session: 'riding' });

    const free = ready();
    free.model.testRoute();
    free.emit('route.loaded', { ...createDemoRoute(), id: STAND_IN_ROUTE_ID });
    expect(free.model.state.testing).toBe(false);
  });

  it('goes on when the connection is lost: the road is here', () => {
    const { model, drop } = ready();
    model.testRoute();
    drop();
    expect(model.state.testing).toBe(true);
  });

  it('can be asked for before there is a route, and not during a ride', () => {
    const { model, emit, telemetry } = setup();
    model.testRouteWhenReady();
    telemetry();
    expect(model.state.testing).toBe(false);
    emit('route.loaded', createDemoRoute());
    telemetry();
    expect(model.state.testing).toBe(true);
    model.leaveTest();
    telemetry();
    expect(model.state.testing).toBe(false);

    const busy = setup();
    busy.model.testRouteWhenReady();
    busy.emit('route.loaded', createDemoRoute());
    busy.telemetry({ session_state: 'riding' });
    busy.telemetry({ session_state: 'not_started' });
    expect(busy.model.state.testing).toBe(false);
  });
});

describe('a workout', () => {
  const workouts: WorkoutInfo[] = [
    {
      ...{ id: 'w', name: 'W', description: null, source: 'standard', duration_s: 60 },
      segments: [
        {
          ...{ kind: 'steady', duration_s: 60, start: 1, end: 1 },
          ...{ cadence_rpm: null, notes: [], rep: null, reps: null },
        },
      ],
    },
  ];
  const state = (change: Partial<WorkoutState> = {}): WorkoutState => ({
    state: 'running',
    workout_id: 'w',
    ftp_w: 200,
    intensity_pct: 100,
    segment: 0,
    target_w: 200,
    segment_left_s: 60,
    workout_left_s: 60,
    next_target_w: null,
    ...change,
  });
  const none = state({ state: 'none', workout_id: null, segment: null, target_w: null });

  function ready() {
    const ui = setup();
    ui.emit('workouts.list', { workouts });
    ui.emit('workout.state', none);
    ui.trainerState();
    ui.telemetry();
    return ui;
  }
  function riding(change: Partial<WorkoutState> = {}) {
    const ui = ready();
    ui.telemetry({ session_state: 'riding' });
    ui.emit('workout.state', state(change));
    if (change.target_w === undefined) ui.holds(200);
    return ui;
  }

  it('is chosen in a panel that closes once the bridge has confirmed it', () => {
    const { model, emit, lastData, types, refuse } = ready();
    model.open('workouts');
    expect(types().at(-1)).toBe('workouts.get_list');
    model.chooseWorkout('w');
    expect(lastData()).toEqual({ workout_id: 'w' });
    expect(model.state).toMatchObject({ panel: 'workouts', choosingWorkout: { id: 'w' } });
    refuse('workouts.select');
    expect(model.state).toMatchObject({ choosingWorkout: null, notices: { workouts: 'No.' } });
    model.chooseWorkout('w');
    emit('workout.state', state({ state: 'chosen', segment: null }));
    expect(model.state).toMatchObject({ panel: null, choosingWorkout: null, notices: {} });
    // Nothing would come back for this one.
    const count = types().length;
    model.open('workouts');
    model.chooseWorkout('w');
    expect(model.state.panel).toBeNull();
    expect(types().length).toBe(count + 1);
  });

  it('is there only with a bridge that knows workouts, which also gets the FTP', () => {
    const old = setup();
    old.telemetry();
    old.model.open('workouts');
    expect(old.model.state.panel).toBeNull();
    old.model.startRide();
    expect(old.lastData()).toEqual({ rider_mass_kg: 75, bike_mass_kg: 8 });
    const { model, lastData } = ready();
    model.startRide();
    expect(lastData()).toEqual({ rider_mass_kg: 75, bike_mass_kg: 8, ftp_w: 200 });
  });

  it('is made harder and easier as a whole', () => {
    const { model, sent } = riding();
    model.shift(1);
    model.adjust(-1); // in a free ride, too
    expect(sent.slice(-2)).toEqual([
      { type: 'control.shift', data: { steps: 1 } },
      { type: 'control.shift', data: { steps: -1 } },
    ]);
  });

  it('leaves the gradient of a free ride to the rider where it lets them ride freely', () => {
    const { model, lastData } = riding({ target_w: null });
    model.adjust(1);
    expect(lastData()).toEqual({ mode: 'sim', gradient_pct: 2.5 });
  });

  it("keeps the rider's own ERG target apart, also when it is over", () => {
    const { model, emit, sent, trainerState, lastData } = riding();
    expect(model.state.resistance).toEqual({ mode: 'course', watts: 150 });
    const count = sent.length;
    model.toggleErg();
    expect(sent.length).toBe(count);
    expect(model.state.notices.resistance).toContain('Leave the workout');
    emit('workout.state', state({ state: 'finished', segment: null, target_w: null }));
    trainerState();
    model.toggleErg();
    expect(lastData()).toEqual({ mode: 'erg', erg_watts: 150 });
  });

  it('is skipped by segment, and left after a question', () => {
    const { model, emit, sent } = riding();
    model.skipSegment();
    expect(sent.at(-1)).toEqual({ type: 'workouts.skip', data: { segment: 0 } });
    model.open('leave');
    model.leaveWorkout();
    expect(sent.at(-1)).toEqual({ type: 'workouts.leave' });
    expect(model.state.panel).toBeNull();
    // It ends while the question is open.
    model.open('leave');
    emit('workout.state', state({ state: 'finished', segment: null }));
    expect(model.state.panel).toBeNull();
    const count = sent.length;
    model.skipSegment();
    model.leaveWorkout();
    model.open('leave');
    expect(model.state.panel).toBeNull();
    expect(sent.length).toBe(count);
  });

  it('can be added from a file', async () => {
    const { model, emit, lastData, types } = ready();
    const file = (size: number) => ({
      ...{ name: 'a.zwo', size },
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode('<x/>').buffer as ArrayBuffer),
    });
    const count = types().length;
    await model.addWorkout(file(2 * 1024 * 1024));
    expect(types().length).toBe(count);
    expect(model.state.notices.workouts).toContain('1 MB');
    await model.addWorkout(file(4));
    expect(lastData()).toEqual({ file_name: 'a.zwo', content: btoa('<x/>') });
    expect(model.state).toMatchObject({ addingWorkout: true, notices: {} });
    emit('workouts.added', { workout_id: 'own:a', already_there: false });
    expect(model.state).toMatchObject({
      addingWorkout: false,
      addedWorkout: { id: 'own:a', alreadyThere: false },
    });
  });
});

describe('what the bridge does by itself', () => {
  it('tells an automatic pause from the rider’s own', () => {
    const { model, telemetry, sent } = setup();
    telemetry({ session_state: 'riding' });
    telemetry({ session_state: 'paused', auto_paused: true });
    expect(model.state).toMatchObject({ session: 'paused', autoPaused: true });
    model.stayPaused();
    expect(sent.at(-1)).toEqual({ type: 'session.pause' });
    telemetry({ session_state: 'paused' });
    expect(model.state).toMatchObject({ session: 'paused', autoPaused: false });
    model.togglePause();
    expect(sent.at(-1)).toEqual({ type: 'session.resume' });
  });
});

describe('the app behind the page', () => {
  const app = { version: '1.2.3', log_file: '/x.log', problem: null, closing: false };

  it('is nothing to quit for a bridge from a terminal', () => {
    const { model } = setup();
    expect(model.state.app).toBeNull();
  });

  it('is quit from here, and says goodbye until it is opened again', () => {
    const { model, connect, drop, emit, sent } = setup();
    emit('app.state', app);
    model.quit(false);
    expect(sent.at(-1)).toEqual({ type: 'app.quit', data: { end_ride: false } });
    expect(model.state.closed).toBe(false); // it may refuse
    emit('app.state', { ...app, closing: true });
    drop();
    expect(model.state.closed).toBe(true);
    connect();
    expect(model.state.closed).toBe(false);
  });

  it('is not said to be closed when it is merely gone', () => {
    const { model, drop, emit } = setup();
    emit('app.state', app);
    drop();
    expect(model.state.closed).toBe(false);
  });
});
