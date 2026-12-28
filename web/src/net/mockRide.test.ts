import { expect, it } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { MockRide } from './mockRide';

it('rides more than a lap at believable numbers', () => {
  const route = createDemoRoute();
  const ride = new MockRide(route);
  let climbing = Infinity;
  let descending = 0;
  let t = 0;
  while (ride.telemetry(0).distance_m < route.total_distance_m * 1.2) {
    ride.step(0.05);
    t += 0.05;
    expect(t).toBeLessThan(1800);
    const f = ride.telemetry(0);
    if (t < 30) continue;
    expect(f.speed_mps).toBeGreaterThan(1.5);
    expect(f.speed_mps).toBeLessThan(23);
    expect(f.power_w).toBeLessThan(400);
    expect(f.hr_bpm).toBeGreaterThan(80);
    expect(f.hr_bpm).toBeLessThan(190);
    expect(f.route_position_m).toBeLessThan(route.total_distance_m);
    if (f.gradient_pct > 5) climbing = Math.min(climbing, f.speed_mps);
    if (f.gradient_pct < -4) descending = Math.max(descending, f.speed_mps);
  }
  expect(climbing).toBeLessThan(5);
  expect(descending).toBeGreaterThan(11);
});

const ride = (seconds: number, mock: MockRide) => {
  for (let i = 0; i < seconds * 20; i++) mock.step(0.05);
};

it('freezes the world while paused, and nothing else', () => {
  const mock = new MockRide(createDemoRoute());
  mock.start(80);
  ride(20, mock);
  const before = mock.telemetry(0);
  mock.state = 'paused';
  ride(5, mock);
  const paused = mock.telemetry(0);
  expect(paused).toMatchObject({
    distance_m: before.distance_m,
    session_elapsed_s: before.session_elapsed_s,
    speed_mps: 0,
  });
  expect(paused.power_w).toBeGreaterThan(50);
  mock.state = 'riding';
  expect(mock.telemetry(0).speed_mps).toBe(before.speed_mps);
});

it('sums up a ride and starts the next from zero', () => {
  const mock = new MockRide(createDemoRoute());
  ride(30, mock); // before the start, so it doesn't count
  mock.start(80);
  expect(mock.telemetry(0)).toMatchObject({ distance_m: 0, route_position_m: 0 });
  ride(300, mock);
  const distance = mock.telemetry(0).distance_m;
  const summary = mock.stop();
  expect(summary.duration_s).toBeCloseTo(300);
  expect(summary.distance_m).toBe(distance);
  expect(summary.energy_kj).toBeCloseTo((summary.avg_power_w * 300) / 1000);
  expect(summary.max_power_w).toBeGreaterThan(summary.avg_power_w);
  expect(summary.avg_cadence_rpm).toBeGreaterThan(50);
  expect(mock.telemetry(0)).toMatchObject({
    session_state: 'not_started',
    session_elapsed_s: null,
  });
  mock.start(80);
  expect(mock.stop()).toMatchObject({ duration_s: 0, distance_m: 0, avg_power_w: 0 });
});

it('holds an ERG target whatever the road does', () => {
  const mock = new MockRide(createDemoRoute());
  mock.ergWatts = 150;
  ride(10, mock);
  for (let i = 0; i < 300; i++) {
    ride(1, mock);
    expect(Math.abs(mock.telemetry(0).power_w - 150)).toBeLessThan(5);
  }
});

it('never pedals in a gear no bike has', () => {
  const mock = new MockRide(createDemoRoute());
  let strange = 0;
  for (let i = 0; i < 20 * 60 * 20; i++) {
    mock.step(0.05);
    const { cadence_rpm, speed_mps } = mock.telemetry(0);
    if (cadence_rpm < 45) continue; // starting to pedal, or stopping
    const ratio = speed_mps / (cadence_rpm / 60) / (2 * Math.PI * 0.34);
    if (ratio < 0.7 || ratio > 5.5) strange += 0.05;
  }
  expect(strange).toBeLessThan(5);
});
