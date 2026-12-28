import { Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { TelemetryMessage } from '../../net/protocol';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { RideState } from '../../ride/rideState';
import { WHEEL_RADIUS } from './bikeFit';
import { GEARS } from './drivetrain';
import { RiderMotion } from './motion';

const TURN = 2 * Math.PI;
const FPS = 60;
const route = new Route(createDemoRoute());

interface Told {
  speedMps: number;
  cadenceRpm: number;
  /** The connection drops this message. */
  lost?: boolean;
}

/** Rides on telemetry as the app does, and measures what turns between two moments. */
function measure(told: (t: number) => Told, seconds: number, from = seconds / 2) {
  const ride = new RideState();
  ride.setRoute(route);
  const motion = new RiderMotion();
  let backend = 0;
  let ticks = 0;
  const turned = { crank: 0, wheel: 0, cassette: 0 };
  let rolled = 0;
  let slip = 0;
  let hardest = 0;
  let overtaken = 0;
  let before = { crank: 0, wheel: 0, cassette: 0 };
  let crankRate = 0;
  for (let i = 0; i < seconds * FPS; i++) {
    const t = i / FPS;
    for (; ticks / 20 <= t; ticks++) {
      const at = ticks / 20;
      const { speedMps, cadenceRpm, lost } = told(at);
      backend += speedMps / 20;
      if (!lost) ride.receive(telemetry(at, route.wrap(backend), speedMps, cadenceRpm), t);
    }
    const was = ride.position;
    const { relocations } = ride;
    ride.update(1 / FPS, t);
    const travelled = ride.relocations === relocations ? ride.position - was : 0;
    motion.update({
      dt: 1 / FPS, position: new Vector3(), heading: 0, gradient: 0, curvature: 0, travelled,
      speedMps: ride.speed, cadenceRpm: ride.cadence, powerW: 200,
    });
    const now = { crank: motion.crankTurn, wheel: motion.wheelTurn, cassette: motion.cassetteTurn };
    const step = (key: keyof typeof now) => {
      const d = (((now[key] - before[key]) % TURN) + TURN) % TURN;
      return d > TURN - 1e-6 ? 0 : d;
    };
    const [crank, wheel, cassette] = [step('crank'), step('wheel'), step('cassette')];
    before = now;
    if (t > 2) {
      slip = Math.max(slip, Math.abs(wheel * WHEEL_RADIUS - travelled));
      hardest = Math.max(hardest, Math.abs(crank * FPS - crankRate) * FPS);
      overtaken = Math.max(overtaken, cassette - wheel);
    }
    crankRate = crank * FPS;
    if (t >= from) {
      turned.crank += crank;
      turned.wheel += wheel;
      turned.cassette += cassette;
      rolled += travelled;
    }
  }
  const over = seconds - from;
  return {
    rpm: (turned.crank / TURN / over) * 60,
    wheelMps: (turned.wheel * WHEEL_RADIUS) / over,
    roadMps: rolled / over,
    cassettePerWheel: turned.cassette / turned.wheel,
    slip,
    /** Greatest angular acceleration of the cranks, rad/s². */
    hardest,
    overtaken,
    motion,
  };
}

function telemetry(t: number, position: number, speed: number, cadence: number): TelemetryMessage {
  const ts = Math.round(t * 1000);
  return {
    type: 'telemetry.state', v: 1, ts,
    data: {
      power_w: 200, cadence_rpm: cadence, speed_mps: speed, hr_bpm: 140, distance_m: 0,
      gradient_pct: 0, timestamp_ms: ts, route_position_m: position, session_state: 'riding',
      session_elapsed_s: 0, auto_paused: false, ride_id: null, profile_id: null,
    },
  };
}

describe('what turns agrees with what the display says', () => {
  for (const [rpm, kmh] of [[50, 5], [60, 9], [75, 20], [90, 34], [105, 45], [120, 70]] as const) {
    it(`${rpm} rpm at ${kmh} km/h`, () => {
      const m = measure(() => ({ speedMps: kmh / 3.6, cadenceRpm: rpm }), 40);
      expect(m.rpm).toBeCloseTo(rpm, 1);
      expect(m.wheelMps * 3.6).toBeCloseTo(kmh, 2);
      expect(m.roadMps * 3.6).toBeCloseTo(kmh, 2);
      expect(m.slip).toBeLessThan(1e-6);
      // Within half a step between two gears of the wheel, and never faster.
      expect(m.cassettePerWheel).toBeGreaterThan(0.89);
      expect(m.overtaken).toBeLessThan(1e-6);
    });
  }

  it('coasts: still legs and sprockets, turning wheels', () => {
    const m = measure(() => ({ speedMps: 70 / 3.6, cadenceRpm: 0 }), 20);
    expect(m.rpm).toBe(0);
    expect(m.cassettePerWheel).toBe(0);
    expect(m.wheelMps * 3.6).toBeCloseTo(70, 2);
  });
});

describe('nothing snaps or slips', () => {
  const steady = { speedMps: 10, cadenceRpm: 90 };
  const cases: Record<string, (t: number) => Told> = {
    'when speed and cadence jump': (t) =>
      t % 6 < 3 ? { speedMps: 14, cadenceRpm: 100 } : { speedMps: 1, cadenceRpm: 0 },
    'when telemetry pauses': (t) => ({ ...steady, lost: t > 10 && t < 13 }),
    'when a ride is paused with the legs going': (t) =>
      t > 10 && t < 20 ? { ...steady, speedMps: 0 } : steady,
  };
  for (const [name, told] of Object.entries(cases)) {
    it(name, () => {
      const m = measure(told, 30);
      expect(m.slip).toBeLessThan(1e-6);
      expect(m.overtaken).toBeLessThan(1e-6);
      expect(m.hardest).toBeLessThan(30);
    });
  }

  it('comes to rest with the feet level, wherever the legs were', () => {
    for (let k = 0; k < 12; k++) {
      const stop = 10 + k * 0.06;
      const { motion, hardest } = measure(
        (t) => (t < stop ? steady : { speedMps: 14, cadenceRpm: 0 }), 15,
      );
      expect(Math.abs(Math.cos(motion.crankTurn))).toBeLessThan(0.05);
      expect(hardest).toBeLessThan(45);
    }
  });

  it('rests the legs of a rider whose bike stands still', () => {
    const m = measure((t) => (t < 10 ? steady : { ...steady, speedMps: 0 }), 30, 20);
    expect(m.rpm).toBeLessThan(0.01);
  });
});

it('shifts to the gear that fits, once, and not on noise', () => {
  const motion = new RiderMotion();
  const ratioFor = (speedMps: number, cadenceRpm: number) =>
    speedMps / WHEEL_RADIUS / ((cadenceRpm / 60) * TURN);
  let shifts = 0;
  const ride = (seconds: number, speedMps: number, cadenceRpm: number) => {
    for (let i = 0; i < seconds * FPS; i++) {
      const { index } = motion.gears;
      const noise = 1 + 0.03 * Math.sin(i * 12.9898);
      motion.update({
        dt: 1 / FPS, position: new Vector3(), heading: 0, gradient: 0, curvature: 0,
        travelled: speedMps / FPS, speedMps, cadenceRpm: cadenceRpm * noise, powerW: 200,
      });
      if (motion.gears.index !== index) shifts++;
    }
  };
  ride(20, 3, 70);
  expect(motion.gears.gear.ratio / ratioFor(3, 70)).toBeCloseTo(1, 0);
  expect(motion.gears.gear.ring).toBe(34);
  ride(20, 14, 95);
  expect(motion.gears.gear.ring).toBe(50);
  expect(shifts).toBeLessThanOrEqual(2);
  const { index } = motion.gears;
  ride(20, 18, 0);
  expect(motion.gears.index).toBe(index); // no shifting without pedalling
});

it('lists gears from easy to hard in steps of at most a quarter', () => {
  for (let i = 1; i < GEARS.length; i++) {
    const step = GEARS[i]!.ratio / GEARS[i - 1]!.ratio;
    expect(step).toBeGreaterThan(1);
    expect(step).toBeLessThan(1.25);
  }
});
