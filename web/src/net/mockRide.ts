import { Route } from '../route/route';
import type { RouteLoaded, SessionState, SessionSummary, TelemetryState } from './protocol';

const G = 9.81;
const AIR_DENSITY = 1.2;
const DRAG_AREA_M2 = 0.32;
const ROLLING_RESISTANCE = 0.005;
const REST_HR = 68;
/** Metres per turn of the cranks in the easiest and the hardest gear. */
const DEVELOPMENT_M = { min: 1.6, max: 10.7 };

export type SummaryFigures = Omit<
  SessionSummary,
  | 'label'
  | 'profile_id'
  | 'rider_name'
  | 'file_path'
  | 'save_error'
  | 'ride_id'
  | 'workout'
  | 'efforts'
>;

/**
 * An invented rider on a route: chooses an effort, pedals, and gets the speed
 * that effort buys on the current gradient. Also keeps the session, as the
 * bridge does. Pure and deterministic, so tests can ride kilometres in
 * milliseconds.
 *
 * This is a stand-in for watching something move, not a reference for the
 * backend's physics.
 */
export class MockRide {
  state: SessionState = 'not_started';
  /** The trainer holds this power, whatever the road does. `null` follows the road. */
  ergWatts: number | null = null;
  /** The gear compared to the neutral one. A bigger gear turns more slowly. */
  gearFactor = 1;
  /** What there are sensors for. Without power the rider coasts to a stop. */
  readonly sensors = { power: true, cadence: true, heartRate: true };

  /** The road in a free ride, in percent. Without a course, the rider sets it. */
  freeGradientPct = 0;

  private route: Route | null = null;
  private massKg = 83;
  private time = 0;
  private speed = 0;
  private power = 0;
  private cadence = 0;
  private heartRate = REST_HR + 20;
  private position = 0;
  private distance = 0;
  private totals = emptyTotals();

  constructor(route: RouteLoaded | null) {
    this.changeRoute(route);
  }

  /** Puts the rider at the start of another road, standing still. `null`: a free ride. */
  changeRoute(route: RouteLoaded | null): void {
    this.route = route && new Route(route);
    this.freeGradientPct = 0;
    this.position = 0;
    this.distance = 0;
    this.speed = 0;
  }

  /** Back to the start of the route. The speed carries over. */
  start(massKg: number): void {
    this.massKg = massKg;
    this.state = 'riding';
    this.position = 0;
    this.distance = 0;
    this.totals = emptyTotals();
  }

  /** Ends the ride; the world stays live. */
  stop(): SummaryFigures {
    const t = this.totals;
    this.state = 'not_started';
    return {
      duration_s: t.elapsed,
      distance_m: this.distance,
      avg_power_w: t.elapsed > 0 ? t.energyJ / t.elapsed : 0,
      max_power_w: t.maxPower,
      avg_hr_bpm: t.heartS > 0 ? t.heartSum / t.heartS : null,
      avg_cadence_rpm: t.pedallingS > 0 ? t.cadenceSum / t.pedallingS : null,
      energy_kj: t.energyJ / 1000,
      elevation_gain_m: this.route && t.climbed,
    };
  }

  step(dt: number): void {
    this.time += dt;
    const { gradient, elevation } = this.road();
    this.pedal(dt, gradient);
    if (this.state === 'paused') return; // the world is frozen, the rider isn't

    const slope = Math.atan(gradient);
    const drive = this.measuredPower() / Math.max(this.speed, 2); // finite push from a standstill
    const resist =
      this.massKg * G * (Math.sin(slope) + ROLLING_RESISTANCE * Math.cos(slope)) +
      0.5 * AIR_DENSITY * DRAG_AREA_M2 * this.speed ** 2;
    this.speed = Math.max(0, this.speed + ((drive - resist) / this.massKg) * dt);
    this.distance += this.speed * dt;
    if (this.route) this.position = this.route.wrap(this.position + this.speed * dt);

    if (this.state === 'riding') {
      this.record(dt, Math.max(0, this.road().elevation - elevation));
    }
  }

  /** `ride_id` is `MockRides`' business. */
  telemetry(timestampMs: number): Omit<TelemetryState, 'ride_id' | 'profile_id'> {
    return {
      power_w: this.measuredPower(),
      cadence_rpm: this.sensors.cadence ? this.cadence : 0,
      speed_mps: this.state === 'paused' ? 0 : this.speed,
      hr_bpm: this.sensors.heartRate ? Math.round(this.heartRate) : null,
      distance_m: this.distance,
      gradient_pct: this.road().gradient * 100,
      timestamp_ms: timestampMs,
      route_position_m: this.route && this.position,
      session_state: this.state,
      auto_paused: false,
      session_elapsed_s: this.state === 'not_started' ? null : this.totals.elapsed,
    };
  }

  private road(): { gradient: number; elevation: number } {
    return this.route?.sample(this.position) ?? { gradient: this.freeGradientPct / 100, elevation: 0 };
  }

  private measuredPower(): number {
    return this.sensors.power ? this.power : 0;
  }

  private pedal(dt: number, gradient: number): void {
    const t = this.time;
    // Harder uphill, soft-pedalling on fast descents, never quite steady.
    const drift = 14 * Math.sin(t / 23) + 9 * Math.sin(t / 7.3) + 5 * Math.sin(t / 1.9);
    const erg = this.ergWatts;
    const coasting = erg === null && gradient < -0.035 && this.speed > 11;
    const targetPower =
      erg !== null
        ? erg + 3 * Math.sin(t / 1.9)
        : coasting
          ? 0
          : clamp(205 + 1500 * gradient + drift, 70, 380);
    this.power += (Math.max(targetPower, 0) - this.power) * ease(dt, 1.2);

    // Riders shift to hold their cadence, but grind on steep ramps.
    const uphill = erg === null ? Math.max(gradient, 0) : 0;
    // Most of a shift goes into how hard they push, some of it into cadence.
    const gear = erg === null ? this.gearFactor ** -0.35 : 1;
    const comfortable = clamp((89 - 230 * uphill) * gear, 50, 110) + 2.5 * Math.sin(t / 5);
    // The legs can't outrun the bike, nor lag behind it: gears only go so far.
    const slowest = (this.speed / DEVELOPMENT_M.max) * 60;
    const fastest = (this.speed / DEVELOPMENT_M.min) * 60;
    const targetCadence = coasting ? 0 : clamp(comfortable, slowest, fastest);
    this.cadence += (targetCadence - this.cadence) * ease(dt, 0.8);

    // The heart follows effort with a lag of about half a minute.
    const targetHeartRate = REST_HR + 0.36 * this.power;
    this.heartRate += (targetHeartRate - this.heartRate) * ease(dt, 35);
  }

  private record(dt: number, climbed: number): void {
    const t = this.totals;
    const now = this.telemetry(0);
    t.elapsed += dt;
    t.energyJ += now.power_w * dt;
    t.maxPower = Math.max(t.maxPower, now.power_w);
    t.climbed += climbed;
    if (now.hr_bpm !== null) {
      t.heartSum += now.hr_bpm * dt;
      t.heartS += dt;
    }
    if (now.cadence_rpm > 1) {
      t.cadenceSum += now.cadence_rpm * dt;
      t.pedallingS += dt;
    }
  }
}

function emptyTotals() {
  return {
    elapsed: 0,
    energyJ: 0,
    maxPower: 0,
    climbed: 0,
    heartSum: 0,
    heartS: 0,
    cadenceSum: 0,
    pedallingS: 0,
  };
}

/** Fraction of the remaining gap an exponential with time constant `tau` closes in `dt`. */
function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
