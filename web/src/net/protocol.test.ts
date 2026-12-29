import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { encodeCommand, parseServerMessage, type ClientCommand, type RoutesList } from './protocol';

const telemetry = {
  power_w: 215.4,
  cadence_rpm: 88,
  speed_mps: 9.72,
  hr_bpm: 142,
  distance_m: 1284.55,
  gradient_pct: 2.5,
  timestamp_ms: 1000,
};
const parse = (type: string, data: unknown, v = 1) =>
  parseServerMessage(JSON.stringify({ type, v, ts: 1000, data }));

describe('workouts', () => {
  const free = { kind: 'free', duration_s: 60, start: null, end: null };
  const steady = { kind: 'steady', duration_s: 60, start: 0.9, end: 0.9 };
  const info = { id: 'w', name: 'W', source: 'own', duration_s: 60, segments: [steady, free] };

  it('leaves out a workout with a segment it does not know', () => {
    const strange = { ...info, id: 'x', segments: [steady, { ...steady, kind: 'sprint' }] };
    const result = parse('workouts.list', { workouts: [info, strange, { ...info, segments: [] }] });
    expect(result).toMatchObject({
      ok: true,
      message: { data: { workouts: [{ id: 'w', segments: [{ start: 0.9, notes: [] }, free] }] } },
    });
    expect(result.ok && 'workouts' in result.message.data && result.message.data.workouts).toHaveLength(1);
  });

  it('reads the state, and a power that is missing is an error', () => {
    expect(parse('workout.state', { state: 'none', intensity_pct: 100 })).toMatchObject({
      message: { data: { state: 'none', workout_id: null, target_w: null } },
    });
    const broken = { ...info, segments: [{ ...steady, end: null }] };
    expect(parse('workouts.list', { workouts: [broken] })).toMatchObject({ reason: 'malformed' });
  });

  it('are asked for by the letter', () => {
    const data = (command: ClientCommand) => JSON.parse(encodeCommand(command, 0)).data;
    expect(data({ type: 'workouts.select', data: { workout_id: null } })).toEqual({ workout_id: null });
    expect(data({ type: 'workouts.skip', data: { segment: 2 } })).toEqual({ segment: 2 });
    expect(data({ type: 'workouts.leave' })).toEqual({});
    const start = { rider_mass_kg: 75, bike_mass_kg: 8 };
    expect(data({ type: 'session.start', data: { ...start, ftp_w: 230.4 } })).toEqual({
      ...{ ...start, ftp_w: 230 },
    });
    expect(data({ type: 'session.start', data: start })).toEqual(start);
  });
});

describe('parseServerMessage', () => {
  it('fills in optional telemetry fields that are missing', () => {
    const result = parse('telemetry.state', telemetry);
    expect(result).toMatchObject({
      ok: true,
      message: {
        ts: 1000,
        data: {
          ...telemetry,
          route_position_m: null,
          session_state: 'not_started',
          session_elapsed_s: null,
        },
      },
    });
  });

  it('ignores unknown fields, types and versions', () => {
    expect(parse('telemetry.state', { ...telemetry, wind_mps: 3 }).ok).toBe(true);
    expect(parse('weather.changed', {})).toMatchObject({ reason: 'ignored' });
    expect(parse('toString', {})).toMatchObject({ reason: 'ignored' });
    expect(parse('telemetry.state', telemetry, 2)).toMatchObject({ reason: 'ignored' });
  });

  it('accepts a missing heart rate but not a missing speed', () => {
    expect(parse('telemetry.state', { ...telemetry, hr_bpm: null }).ok).toBe(true);
    expect(parse('telemetry.state', { ...telemetry, speed_mps: null })).toMatchObject({
      reason: 'malformed',
    });
  });

  it('survives garbage', () => {
    for (const raw of ['', 'nope', '[]', 'null', '{"type":1}', new ArrayBuffer(2)]) {
      expect(parseServerMessage(raw)).toMatchObject({ ok: false, reason: 'malformed' });
    }
  });

  it('reads the state of the ride', () => {
    const result = parse('telemetry.state', {
      ...telemetry,
      session_state: 'paused',
      session_elapsed_s: 131.4,
    });
    expect(result).toMatchObject({
      message: { data: { session_state: 'paused', session_elapsed_s: 131.4 } },
    });
  });

  it('reads devices with their state, roles and errors', () => {
    const device = {
      id: 'a',
      name: 'Cadence pod',
      kind: 'cadence',
      rssi: null,
      connected: false,
      services: ['cycling_speed_cadence'],
      state: 'failed',
      error: { reason: 'not_found', message: 'Wake it up.' },
      roles: ['cadence'],
      active_roles: ['cadence'],
    };
    const data = { scanning: true, remembered: false, devices: [device] };
    expect(parse('sensor.discovered', data)).toMatchObject({ ok: true, message: { data } });
  });

  it('copes with device values it does not know', () => {
    const result = parse('sensor.discovered', {
      devices: [
        {
          id: 'a',
          name: 'A',
          kind: 'radar',
          rssi: null,
          connected: true,
          roles: ['radar', 'speed'],
          error: { reason: 'gremlins', message: 'It has gremlins.' },
        },
      ],
    });
    expect(result).toMatchObject({
      message: {
        data: {
          scanning: false,
          remembered: true,
          devices: [
            {
              kind: 'unknown',
              state: 'connected',
              roles: ['speed'],
              active_roles: [],
              error: { reason: 'connection_failed', message: 'It has gremlins.' },
            },
          ],
        },
      },
    });
  });

  it('reads a summary with and without the optional figures', () => {
    const data = {
      label: null,
      duration_s: 3605.2,
      distance_m: 31250.4,
      avg_power_w: 204.7,
      max_power_w: 612,
      avg_hr_bpm: null,
      avg_cadence_rpm: null,
      energy_kj: 738,
      elevation_gain_m: null,
      file_path: '/rides/a.fit',
      save_error: null,
    };
    expect(parse('session.summary', data)).toMatchObject({ ok: true, message: { data } });
    expect(parse('session.summary', { ...data, duration_s: undefined })).toMatchObject({
      reason: 'malformed',
    });
  });

  it('reads climbs and laps, leaving out what it does not know', () => {
    const lap = {
      ...{ kind: 'lap', name: 'Lap 1', lap: 1, start_m: 0, length_m: 5000, started_at_s: 0 },
      ...{ time_s: 911.8, paused: true, counts: true, best_s: null, is_record: true },
    };
    const way = {
      ...{ kind: 'climb', climb: 0, name: 'The climb', lap: 2, started_at_s: 950 },
      ...{ behind_s: -4, paused: false },
    };
    const data = {
      ...{ under_way: [way], finished: [lap], climb_bests_s: [null, 205.3], lap_best_s: 911.8 },
    };
    const sprint = { ...lap, kind: 'sprint' };
    expect(parse('efforts.state', { ...data, finished: [sprint, lap] })).toMatchObject({
      message: { data },
    });
    expect(parse('efforts.state', {})).toMatchObject({
      message: { data: { under_way: [], finished: [], climb_bests_s: [], lap_best_s: null } },
    });
    const laps = [{ route_id: 'r', profile_id: 'p', time_s: 911.8 }];
    expect(parse('records.list', { laps })).toMatchObject({ message: { data: { laps } } });
  });

  it('reads the ghosts', () => {
    const ride = {
      ...{ ride_id: 'a', profile_id: 'p', started_at: '2026-12-27T18:30:00+01:00' },
      ...{ duration_s: 900, distance_m: 5100, lap_s: null, best: true },
    };
    const list = { route_id: 'r', rides: [ride] };
    expect(parse('ghosts.list', list)).toMatchObject({ message: { data: list } });
    const track = { distance_m: [0, 1.25], cadence_rpm: [0, 60], power_w: [0, 180] };
    const loaded = { for_ride: 'b', ghost: { ride_id: 'a', started_at: 'then', ...track } };
    expect(parse('ghost.loaded', loaded)).toMatchObject({ message: { data: loaded } });
    expect(parse('ghost.loaded', { for_ride: 'b', ghost: null })).toMatchObject({
      message: { data: { for_ride: 'b', ghost: null } },
    });
    const damaged = { ...loaded.ghost, distance_m: [0, 'far'] };
    expect(parse('ghost.loaded', { for_ride: 'b', ghost: damaged })).toMatchObject({ ok: false });
  });

  it('gets along with a bridge that times nothing', () => {
    const route = parse('route.loaded', createDemoRoute());
    expect(route).toMatchObject({ message: { data: { climbs: [] } } });
    const figures = {
      ...{ duration_s: 1, distance_m: 1, avg_power_w: 1, max_power_w: 1, energy_kj: 1 },
      ...{ id: 'a', started_at: '2026-12-27T18:30:00+01:00', file_path: '/a.fit' },
    };
    for (const type of ['session.summary', 'rides.updated']) {
      expect(parse(type, figures)).toMatchObject({ message: { data: { efforts: [] } } });
    }
  });

  it('reads the state of the trainer', () => {
    const data = {
      controllable: true,
      mode: 'erg',
      erg_watts: 900,
      erg_applied_watts: 800,
      erg_min_watts: 0,
      erg_max_watts: 800,
      gear: 12,
      gear_count: 24,
      gear_ratio: 2.4,
      model: 'D500V2',
      firmware: '1.06',
      control: 'granted',
      road: 'level',
      holds_power: false,
      problem: 'A word.',
    };
    expect(parse('trainer.state', data)).toMatchObject({ ok: true, message: { data } });
    const quiet = { controllable: false, mode: 'sim', gear: 1, gear_count: 2, gear_ratio: 1 };
    expect(parse('trainer.state', quiet)).toMatchObject({
      message: { data: { erg_watts: null, erg_max_watts: null, firmware: null, road: null } },
    });
  });

  it('reads the remote and refuses buttons it does not have', () => {
    const state = { state: 'connected', name: 'BikeControl' };
    expect(parse('remote.state', state)).toMatchObject({ message: { data: state } });
    // A bridge from before steering was told apart says nothing of letting go.
    expect(parse('remote.button', { button: 'back' })).toMatchObject({ message: { data: { button: 'back', pressed: true } } });
    expect(parse('remote.button', { button: 'steer_left', pressed: false })).toMatchObject({ message: { data: { pressed: false } } });
    expect(parse('remote.button', { button: 'eject' })).toMatchObject({ reason: 'malformed' });
  });

  it('reads what an app says about itself and its computer', () => {
    const problem = { reason: 'bluetooth_off', message: 'Turn it on.' };
    const data = { version: '1.2.3', log_file: '/x.log', problem, closing: false };
    expect(parse('app.state', data)).toMatchObject({
      message: { data: { version: '1.2.3', log_file: '/x.log', problem: 'Turn it on.' } },
    });
    expect(parse('app.state', { version: '1.2.3' })).toMatchObject({
      message: { data: { log_file: null, problem: null, closing: false } },
    });
  });

  it('reads a route and rejects one that goes backwards', () => {
    const route = createDemoRoute();
    expect(parse('route.loaded', route).ok).toBe(true);
    const points = route.points.map((p) => ({ ...p }));
    points[5]!.distance_m = points[4]!.distance_m;
    expect(parse('route.loaded', { ...route, points })).toMatchObject({ reason: 'malformed' });
  });
});

describe('encodeCommand', () => {
  const encode = (command: ClientCommand) => JSON.parse(encodeCommand(command, 12.6));

  it('wraps commands in the envelope with an integer timestamp', () => {
    expect(encode({ type: 'session.pause' })).toEqual({
      type: 'session.pause',
      v: 1,
      ts: 13,
      data: {},
    });
  });

  it('never sends fields the protocol does not define', () => {
    const data = { rider_mass_kg: 78, bike_mass_kg: 8.5, ftp: 250 };
    expect(encode({ type: 'session.start', data }).data).toEqual({
      rider_mass_kg: 78,
      bike_mass_kg: 8.5,
    });
  });

  it('leaves optional fields out instead of sending undefined', () => {
    expect(encode({ type: 'control.start_scan' }).data).toEqual({});
    expect(encode({ type: 'control.start_scan', data: { duration_s: 30 } }).data).toEqual({
      duration_s: 30,
    });
    expect(encode({ type: 'control.disconnect_device', data: { id: 'a' } }).data).toEqual({
      id: 'a',
    });
    expect(
      encode({ type: 'control.disconnect_device', data: { id: 'a', role: 'cadence' } }).data,
    ).toEqual({ id: 'a', role: 'cadence' });
  });

  it('sends whole steps', () => {
    expect(encode({ type: 'control.shift', data: { steps: -1 } }).data).toEqual({ steps: -1 });
  });

  it('sends whole watts and refuses non-finite numbers', () => {
    const erg = (erg_watts: number): ClientCommand => ({
      type: 'control.set_resistance',
      data: { mode: 'erg', erg_watts },
    });
    expect(encode(erg(219.7)).data).toEqual({ mode: 'erg', erg_watts: 220 });
    expect(() => encode(erg(NaN))).toThrow(RangeError);
  });
});

describe('rides', () => {
  const ride = {
    id: 'a',
    started_at: '2026-12-27T18:30:00+01:00',
    duration_s: 1,
    distance_m: 2,
    avg_power_w: 3,
    max_power_w: 4,
    energy_kj: 5,
    file_path: '/a.fit',
  };

  it('fills in what a ride may lack and skips pictures it does not know', () => {
    const screenshots = [
      { moment: 'start', file_path: '/a.start.jpg' },
      { moment: 'crash', file_path: '/a.crash.jpg' },
    ];
    const result = parse('rides.list', { rides: [{ ...ride, screenshots }] });
    expect(result).toMatchObject({
      ok: true,
      message: {
        data: {
          has_more: false,
          before: null,
          rides: [{ label: null, screenshots: [{ moment: 'start' }] }],
        },
      },
    });
  });

  it('ignores what an older bridge says about uploads', () => {
    expect(parse('strava.status', { state: 'connected' })).toMatchObject({ reason: 'ignored' });
    const upload = { state: 'uploaded', activity_url: 'https://x/1' };
    const result = parse('rides.updated', { ...ride, upload });
    expect(result).toMatchObject({ ok: true, message: { data: { id: 'a' } } });
    expect(JSON.stringify(result)).not.toContain('upload');
  });

  it('sends only what each command may carry', () => {
    const data = (command: ClientCommand) => JSON.parse(encodeCommand(command, 0)).data;
    expect(data({ type: 'rides.get_list', data: { limit: 5 } })).toEqual({ limit: 5 });
    const file = { ride_id: 'a', extra: 1 };
    expect(data({ type: 'rides.get_file', data: file })).toEqual({ ride_id: 'a' });
    const shot = { ride_id: 'a', moment: 'start' as const, image: 'AA', extra: 1 };
    expect(data({ type: 'rides.add_screenshot', data: shot })).toEqual({
      ride_id: 'a',
      moment: 'start',
      image: 'AA',
    });
  });
});

describe('routes', () => {
  const info = {
    ...{ id: 'a', name: 'A', source: 'own', total_distance_m: 900, is_loop: true },
    ...{ climbing_m: 5, steepest_pct: 1.5, profile: [1, 2, 1] },
  };

  it.each([
    ['alpine', 'alpine'],
    ['outback', 'outback'],
    ['coast', 'coast'],
    ['moon', 'countryside'],
    [null, 'countryside'],
    [undefined, 'countryside'],
  ])('takes a biome of %s for %s', (biome, read) => {
    expect(parse('routes.list', { routes: [{ ...info, biome }], selected: null })).toMatchObject({
      message: { data: { routes: [{ biome: read }] } },
    });
    const points = [0, 9].map((d) => ({ distance_m: d, x_m: d, y_m: 0, elevation_m: 0 }));
    const road = { id: 'a', name: 'A', total_distance_m: 9, is_loop: false, points, biome };
    expect(parse('route.loaded', road)).toMatchObject({ message: { data: { biome: read } } });
  });

  it('reads the list, without the routes it has no use for', () => {
    const routes = [info, { ...info, source: 'shared' }, { ...info, profile: [] }];
    expect(parse('routes.list', { routes, selected: null })).toMatchObject({
      ok: true,
      message: { data: { routes: [{ ...info, description: null, biome: 'countryside' }], selected: null } },
    });
    expect(parse('routes.list', { routes: [{ ...info, profile: [1, 'x'] }] }).ok).toBe(false);
  });

  it('knows a landscape that was chosen, and a bridge that offers none', () => {
    const chosen = (extra: object) => {
      const parsed = parse('routes.list', { routes: [{ ...info, ...extra }], selected: null });
      return (parsed as { message: { data: RoutesList } }).message.data.routes[0]!.chosen_biome;
    };
    expect(chosen({ chosen_biome: 'outback' })).toBe('outback');
    expect(chosen({ chosen_biome: null })).toBeNull();
    expect(chosen({})).toBeUndefined();
    const sent = (command: ClientCommand) =>
      (JSON.parse(encodeCommand(command, 0)) as { data: unknown }).data;
    const automatic = { route_id: 'a', biome: null };
    expect(sent({ type: 'routes.set_biome', data: automatic })).toEqual(automatic);
    const file = { file_name: 'a.gpx', content: 'AA' };
    expect(sent({ type: 'routes.add', data: file })).toEqual(file);
    expect(sent({ type: 'routes.add', data: { ...file, biome: 'alpine' } })).toEqual({ ...file, biome: 'alpine' });
  });

  it('says a free ride outright', () => {
    const sent = JSON.parse(
      encodeCommand({ type: 'routes.select', data: { route_id: null } }, 0),
    ) as { data: unknown };
    expect(sent.data).toEqual({ route_id: null });
  });
});
