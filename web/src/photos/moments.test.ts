import { expect, it } from 'vitest';
import type { RouteLoaded, TelemetryState } from '../net/protocol';
import { MockRide } from '../net/mockRide';
import { createDemoRoute } from '../route/demoRoute';
import { describeFinish, describeMoment } from './caption';
import { findPlaces, PhotoMoments } from './moments';

function course(...elevations: number[]): Pick<RouteLoaded, 'points'> {
  return {
    points: elevations.map((elevation_m, i) => ({
      distance_m: i * 50,
      x_m: i * 50,
      y_m: 0,
      elevation_m,
    })),
  };
}

const riding = (change: Partial<TelemetryState> = {}): TelemetryState => ({
  power_w: 200,
  cadence_rpm: 90,
  speed_mps: 7,
  hr_bpm: 140,
  distance_m: 0,
  gradient_pct: 2,
  timestamp_ms: 0,
  route_position_m: null,
  session_state: 'riding',
  session_elapsed_s: 100,
  auto_paused: false,
  ride_id: 'a',
  profile_id: null,
  ...change,
});

it('finds the highest point and the steepest stretch', () => {
  const flat = Array(10).fill(10);
  const { highest, steepest } = findPlaces(course(10, 11, 16, 21, 22, ...Array(8).fill(23), 40, 24));
  expect(highest).toEqual({ position: 650, elevation: 40 });
  expect(steepest).toBeNull(); // the last ramp, too close to the top
  expect(findPlaces(course(10, 10, 15, 20, 21, 22, 23, 24, 25)).steepest).toEqual({
    position: 100,
    gradientPct: 10,
  });
  expect(findPlaces(course(...flat))).toEqual({ highest: null, steepest: null });
});

it('takes each place once per ride, and not when moved there', () => {
  const moments = new PhotoMoments();
  moments.setRoute(course(0, 0, 0, 0, 0, 1, 12, 5, 0, 0, 0, 0, 0));
  const at = (route_position_m: number, ride_id = 'a') =>
    moments.observe(riding({ route_position_m, ride_id }));
  expect(at(290)).toBeNull();
  expect(at(301)).toBe('highest');
  expect(at(290)).toBeNull();
  expect(at(301)).toBeNull();
  expect(at(20, 'b')).toBeNull();
  expect(at(320, 'b')).toBeNull(); // a jump
  expect(at(299, 'b')).toBeNull();
  expect(at(300, 'b')).toBe('highest');
});

it('takes no pictures without a ride, while paused, or of a start long gone', () => {
  const moments = new PhotoMoments();
  const at = (change: Partial<TelemetryState>) => moments.observe(riding(change));
  expect(at({ ride_id: null, session_state: 'not_started', session_elapsed_s: null })).toBeNull();
  expect(at({ session_elapsed_s: 200 })).toBeNull();
  expect(at({ session_elapsed_s: 12, ride_id: 'b', profile_id: null, session_state: 'paused' })).toBeNull();
  expect(at({ session_elapsed_s: 12, ride_id: 'b' })).toBe('start');
  expect(at({ session_elapsed_s: 13, ride_id: 'b' })).toBeNull();
});

it('waits for the speed to peak, and wants more the next time', () => {
  const moments = new PhotoMoments();
  let elapsed = 100;
  const ride = (speeds: number[]) =>
    speeds
      .map((speed_mps) =>
        moments.observe(riding({ speed_mps, session_elapsed_s: (elapsed += 0.5) })),
      )
      .filter(Boolean).length;
  expect(ride([9, 10, 11, 12, 13])).toBe(0);
  expect(ride([13, 13, 12.9])).toBe(1);
  expect(ride([12, 11, 13.2, 13.2, 13.1])).toBe(0);
  expect(ride([15, 15, 15])).toBe(1);
});

it('stays at a handful of pictures on a real course', () => {
  const route = createDemoRoute();
  const moments = new PhotoMoments();
  moments.setRoute(route);
  const ride = new MockRide(route);
  ride.start(83);
  const taken: string[] = [];
  for (let i = 0; i < 20 * 60 * 40; i++) {
    ride.step(0.05);
    const moment = moments.observe({ ...ride.telemetry(i * 50), ride_id: 'a', profile_id: null });
    if (moment) taken.push(moment);
  }
  expect(taken[0]).toBe('start');
  expect(taken).toContain('highest');
  expect(taken.filter((m) => m === 'top_speed').length).toBeGreaterThan(0);
  expect(taken.length).toBeLessThan(12);
});

it('puts the figure that matters first', () => {
  const t = riding({ speed_mps: 15, distance_m: 4210, session_elapsed_s: 700, gradient_pct: 8.4 });
  const context = { place: 'Loop', elevation: 412.4 };
  expect(describeMoment('highest', t, context)).toEqual({
    title: 'Highest point',
    figures: [
      ['412', 'm'],
      ['200', 'W'],
      ['54.0', 'km/h'],
      ['4.21', 'km'],
      ['11:40', ''],
    ],
  });
  expect(describeMoment('top_speed', t, context).figures[0]).toEqual(['54.0', 'km/h']);
  expect(describeMoment('steepest', t, context).figures[0]).toEqual(['8.4', '%']);
  expect(describeMoment('start', t, context).title).toBe('Loop');
  const summary = {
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
    ride_id: 'a',
    workout: null,
    efforts: [],
  };
  expect(describeFinish(summary, null).title).toBe('Finish');
  expect(describeFinish({ ...summary, label: 'Tuesday' }, 'Loop').title).toBe('Tuesday');
});
