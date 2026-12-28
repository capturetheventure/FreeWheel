import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDemoRoute } from '../route/demoRoute';
import { ROUTE_WAIT_MS, STAND_IN_ROUTE_ID, withFreeRideWorld } from './freeRideWorld';
import type { ServerMessage, TelemetryMessage } from './protocol';
import { SourceEvents, type TelemetrySource } from './source';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const events = new SourceEvents();
  const backend: TelemetrySource = {
    kind: 'bridge',
    status: { state: 'connected' },
    start() {},
    stop() {},
    send: () => true,
    onMessage: events.onMessage.bind(events),
    onStatus: events.onStatus.bind(events),
  };
  const received: ServerMessage[] = [];
  const source = withFreeRideWorld(backend);
  source.onMessage((m) => received.push(m));
  source.start();
  const frame = (ms: number, distance_m = 0, route_position_m: number | null = null) => {
    events.emit({
      type: 'telemetry.state',
      v: 1,
      ts: ms,
      data: {
        power_w: 200,
        cadence_rpm: 90,
        speed_mps: 10,
        hr_bpm: null,
        distance_m,
        gradient_pct: 0,
        timestamp_ms: ms,
        route_position_m,
        session_state: 'not_started',
        session_elapsed_s: null,
        auto_paused: false,
        ride_id: null,
        profile_id: null,
      },
    });
    return (received.at(-1) as TelemetryMessage).data;
  };
  return { events, received, frame };
}

it('places the rider on a stand-in loop by distance when there is no route', () => {
  const { received, frame } = setup();
  expect(frame(0, 500).route_position_m).toBeNull();
  vi.advanceTimersByTime(ROUTE_WAIT_MS);
  expect(received.at(-1)).toMatchObject({
    type: 'route.loaded',
    data: { id: STAND_IN_ROUTE_ID },
  });
  expect(frame(1000, 500).route_position_m).toBeCloseTo(500);
  expect(frame(1050, 0).route_position_m).toBe(0);
  const lap = createDemoRoute().total_distance_m;
  const data = frame(1100, lap + 20);
  expect(data.route_position_m).toBeCloseTo(20);
  expect(data.distance_m).toBeCloseTo(lap + 20); // only the position is made up
});

it('steps aside for a real route, early or late', () => {
  for (const wait of [0, ROUTE_WAIT_MS]) {
    const { events, received, frame } = setup();
    vi.advanceTimersByTime(wait);
    const data = { ...createDemoRoute(), id: 'real' };
    events.emit({ type: 'route.loaded', v: 1, ts: 0, data });
    vi.advanceTimersByTime(ROUTE_WAIT_MS * 2);
    expect(received.at(-1)).toMatchObject({ type: 'route.loaded', data: { id: 'real' } });
    expect(frame(5000, 900, 33).route_position_m).toBe(33);
  }
});

it('comes back when the bridge is restarted without a route', () => {
  const { events, received, frame } = setup();
  events.emit({ type: 'route.loaded', v: 1, ts: 0, data: { ...createDemoRoute(), id: 'real' } });
  expect(frame(0, 40, 40).route_position_m).toBe(40);
  expect(frame(1000, 500).route_position_m).toBeCloseTo(500);
  expect(received.at(-2)).toMatchObject({
    type: 'route.loaded',
    data: { id: STAND_IN_ROUTE_ID },
  });
});
