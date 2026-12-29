import { expect, it } from 'vitest';
import type { TelemetryMessage } from '../net/protocol';
import { createDemoRoute } from '../route/demoRoute';
import { Route } from '../route/route';
import { RideState } from './rideState';

const route = new Route(createDemoRoute());

function frame(t: number, position: number | null, speed: number): TelemetryMessage {
  const ts = Math.round(t * 1000);
  return {
    type: 'telemetry.state',
    v: 1,
    ts,
    data: {
      power_w: 200,
      cadence_rpm: 90,
      speed_mps: speed,
      hr_bpm: 140,
      distance_m: 0,
      gradient_pct: 0,
      timestamp_ms: ts,
      route_position_m: position,
      session_state: 'riding',
      session_elapsed_s: 0,
      auto_paused: false,
      ride_id: null,
      profile_id: null,
    },
  };
}

/** Rides at `speedAt(t)` with 20 Hz frames delivered late by a varying delay. */
function simulate(opts: {
  start: number;
  seconds: number;
  fps: number;
  jitter: number;
  speedAt?: (t: number) => number;
}) {
  const { start, seconds, fps, jitter, speedAt = () => 10 } = opts;
  const state = new RideState();
  state.setRoute(route);
  const steps: number[] = [];
  const errors: number[] = [];
  let backend = start;
  let t = 0;
  let previous: number | null = null;
  const queue: { at: number; message: TelemetryMessage }[] = [];
  let nextFrame = 0;
  for (let i = 0; i < seconds * fps; i++) {
    t = i / fps;
    while (nextFrame <= t) {
      const n = Math.round(nextFrame * 20);
      const delay = jitter * Math.abs(Math.sin(n * 12.9898));
      queue.push({ at: nextFrame + delay, message: frame(nextFrame, route.wrap(backend), speedAt(nextFrame)) });
      backend += speedAt(nextFrame) * 0.05;
      nextFrame += 0.05;
    }
    // A clock 1000 s away from ours, as two processes have.
    while (queue[0] && queue[0].at <= t) state.receive(queue.shift()!.message, t + 1000);
    state.update(1 / fps, t + 1000);
    if (previous !== null) steps.push(state.position - previous);
    previous = state.position;
    errors.push(backend - state.position);
  }
  return { state, steps, errors };
}

it('moves evenly despite network jitter', () => {
  const { steps } = simulate({ start: 100, seconds: 20, fps: 120, jitter: 0.03 });
  const settled = steps.slice(120 * 5);
  const expected = 10 / 120;
  for (const step of settled) {
    expect(step).toBeGreaterThan(expected * 0.9);
    expect(step).toBeLessThan(expected * 1.1);
  }
});

it('stays close to the backend through hard speed changes and never reverses', () => {
  const speedAt = (t: number) => (t % 6 < 3 ? 14 : 1);
  const { steps, errors } = simulate({ start: 0, seconds: 30, fps: 60, jitter: 0.02, speedAt });
  expect(Math.min(...steps.slice(5))).toBeGreaterThanOrEqual(0);
  expect(Math.max(...errors.map(Math.abs))).toBeLessThan(4);
});

it('crosses the start line of a loop without a relocation', () => {
  const { state, steps } = simulate({
    start: route.length - 50,
    seconds: 15,
    fps: 60,
    jitter: 0,
  });
  expect(state.relocations).toBe(2); // the route, then the first position
  expect(Math.max(...steps.slice(5))).toBeLessThan(0.5);
  expect(state.position).toBeGreaterThan(route.length + 90);
});

it('snaps when the backend puts the rider somewhere else', () => {
  const { state } = simulate({ start: 1000, seconds: 5, fps: 60, jitter: 0 });
  const before = state.relocations;
  state.receive(frame(5.05, 0, 0), 1005.05);
  expect(state.relocations).toBe(before + 1);
  expect(state.position % route.length).toBeCloseTo(0);
});

it('rolls to a stop when telemetry ends', () => {
  const { state } = simulate({ start: 0, seconds: 5, fps: 60, jitter: 0 });
  for (let i = 1; i < 60 * 5; i++) state.update(1 / 60, 1005 + i / 60);
  expect(state.speed).toBeLessThan(0.01);
  const stopped = state.position;
  state.update(1 / 60, 1011);
  expect(state.position - stopped).toBeLessThan(0.001);
});

it('closes up gently after a gap in the telemetry', () => {
  const state = new RideState();
  state.setRoute(route);
  let fastest = 0;
  for (let i = 0; i < 60 * 30; i++) {
    const t = i / 60;
    const lost = t > 10 && t < 13;
    if (i % 3 === 0 && !lost) state.receive(frame(t, 10 * t, 10), t);
    const before = state.position;
    state.update(1 / 60, t);
    if (i > 0) fastest = Math.max(fastest, (state.position - before) * 60);
  }
  expect(state.relocations).toBe(2); // the route, then the first position
  expect(fastest).toBeLessThan(13.1);
  expect(Math.abs(state.position - 300)).toBeLessThan(1);
});

it('keeps the riding time, which stands still in a pause, and the laps before', () => {
  const state = new RideState();
  state.setRoute(route);
  const at = (t: number, elapsed: number | null, session: 'riding' | 'paused', distance = 0) => {
    const message = frame(t, route.wrap(distance), 0);
    Object.assign(message.data, { session_elapsed_s: elapsed, session_state: session, distance_m: distance });
    state.receive(message, t);
    for (let k = 0; k < 3; k++) state.update(1 / 60, t + k / 60);
  };
  let before = 0;
  for (let i = 0; i <= 100; i++) {
    at(i / 20, i / 20, 'riding');
    expect(state.elapsed).toBeGreaterThanOrEqual(before);
    before = state.elapsed;
  }
  expect(state.elapsed).toBeCloseTo(5, 1);
  for (let i = 1; i <= 60; i++) at(5 + i / 20, 5.02, 'paused');
  expect(state.elapsed).toBeCloseTo(5.02, 1);
  // Another ride starts from nothing, and a page opened in the third lap knows of two.
  at(9, 0.05, 'riding');
  expect(state.elapsed).toBeLessThan(0.2);
  const opened = new RideState();
  opened.setRoute(route);
  const message = frame(1, 300, 0);
  message.data.distance_m = 2 * route.length + 300;
  opened.receive(message, 1);
  expect(opened.lapsBefore).toBeCloseTo(2 * route.length);
});

it('has no laps on a road with an end, although the distance counts on there', () => {
  const road = new Route({ ...createDemoRoute(), is_loop: false });
  const state = new RideState();
  state.setRoute(road);
  const message = frame(1, road.length, 0);
  message.data.distance_m = road.length + 500;
  state.receive(message, 1);
  expect(state.lapsBefore).toBe(0);
});
