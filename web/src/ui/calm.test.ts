import { describe, expect, it } from 'vitest';
import type { TelemetryState } from '../net/protocol';
import { CalmFigures } from './calm';

const FRAME_MS = 50;

const frame = (at: number, change: Partial<TelemetryState> = {}): TelemetryState => ({
  power_w: 200,
  cadence_rpm: 90,
  speed_mps: 10,
  hr_bpm: 140,
  distance_m: at / 100,
  gradient_pct: 2,
  timestamp_ms: at,
  route_position_m: at / 100,
  session_state: 'riding',
  session_elapsed_s: at / 1000,
  auto_paused: false,
  ride_id: 'a',
  profile_id: null,
  ...change,
});

/** What is shown over `seconds`, for a sensor that reports every `everyMs`. */
function shown(seconds: number, everyMs: number, power: (reading: number) => number) {
  const calm = new CalmFigures();
  const out: TelemetryState[] = [];
  for (let at = 0; at < seconds * 1000; at += FRAME_MS) {
    out.push(calm.next(frame(at, { power_w: power(Math.floor(at / everyMs)) })));
  }
  return out;
}

describe('power', () => {
  // 1 and 2 Hz are what trainers send over Bluetooth, 4 Hz is the simulated one.
  for (const everyMs of [1000, 500, 250]) {
    it(`changes at most once a second and hardly at all, reported every ${everyMs} ms`, () => {
      // An even effort, as trainers report it: 20 W up and down.
      const figures = shown(30, everyMs, (n) => 200 + [20, -15, 5, -20, 10, 0][n % 6]!);
      const watts = figures.map((f) => f.power_w);
      const changes = watts.filter((w, i) => i > 0 && w !== watts[i - 1]).length;
      expect(changes).toBeLessThanOrEqual(30);
      for (const w of watts.slice(3000 / FRAME_MS)) expect(Math.abs(w - 200)).toBeLessThan(10);
    });
  }

  it('is there three seconds after a sprint begins', () => {
    const figures = shown(10, 1000, (n) => (n < 5 ? 150 : 450));
    const at = (seconds: number) => figures[Math.round((seconds * 1000) / FRAME_MS)]!.power_w;
    expect(at(4.9)).toBe(150);
    expect(at(6.1)).toBeGreaterThan(200);
    expect(at(8.05)).toBeGreaterThan(445);
  });
});

it('leaves everything that isn’t a figure as it is', () => {
  const calm = new CalmFigures();
  calm.next(frame(0));
  const raw = frame(450, { speed_mps: 11, hr_bpm: 141, gradient_pct: 3 });
  expect(calm.next(raw)).toEqual({ ...raw, speed_mps: 10, hr_bpm: 140, gradient_pct: 2 });
});

it('shows a stop of the legs with the next figure', () => {
  const calm = new CalmFigures();
  for (let at = 0; at < 3000; at += FRAME_MS) calm.next(frame(at));
  expect(calm.next(frame(3000, { cadence_rpm: 0 })).cadence_rpm).toBe(0);
});

it('begins anew with a ride, a pause, and after a gap', () => {
  const calm = new CalmFigures();
  calm.next(frame(0));
  expect(calm.next(frame(50, { ride_id: 'b', power_w: 90 })).power_w).toBe(90);
  const paused = { ride_id: 'b', session_state: 'paused', speed_mps: 0 } as const;
  expect(calm.next(frame(100, paused)).speed_mps).toBe(0);
  expect(calm.next(frame(9000, { ...paused, power_w: 30 })).power_w).toBe(30);
  expect(calm.next(frame(10, { ...paused, power_w: 40 })).power_w).toBe(40); // another bridge
});

it('shows a gradient the rider sets at once', () => {
  const calm = new CalmFigures();
  const free = { route_position_m: null };
  calm.next(frame(0, free));
  expect(calm.next(frame(50, { ...free, gradient_pct: 2.5 })).gradient_pct).toBe(2.5);
});
