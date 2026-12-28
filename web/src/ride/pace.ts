import type { Course } from '../ui/profile';

/*
 * The bridge's own physics (`physics/simulation.py`), ridden ahead of time: the
 * same forces, constants and implicit step. `pace.test.ts` holds it to figures
 * from there.
 */
const G = 9.80665;
const DRAG_AREA_M2 = 0.32;
const ROLLING_RESISTANCE = 0.004;
const AIR_DENSITY = 1.225;
const EFFICIENCY = 0.976;

/** What most people keep up for hours, as a share of what they can hold for one. */
export const STEADY_SHARE_OF_FTP = 0.7;

const STEP_S = 1;
/** A rider who gets nowhere has no time to be told. */
const LONGEST_S = 24 * 3600;

export interface Pace {
  /** Rider and bike. */
  massKg: number;
  powerW: number;
}

/** The speed after `dt` seconds at a constant power on a constant slope. */
export function speedAfter(speed: number, gradientPct: number, dt: number, { massKg, powerW }: Pace): number {
  const slope = Math.atan(gradientPct / 100);
  const force = massKg * G * (Math.sin(slope) + ROLLING_RESISTANCE * Math.cos(slope));
  const a = (dt * AIR_DENSITY * DRAG_AREA_M2) / massKg;
  const b = (dt * force) / massKg;
  const c = speed * speed + (2 * dt * EFFICIENCY * powerW) / massKg;
  const root = Math.sqrt(b * b + c);
  let v = b <= 0 ? root - b : c / (root + b);
  if (v === 0) return 0;
  for (let i = 0; i < 20; i++) {
    const off = (((a * v + 1) * v + 2 * b) * v - c) / ((3 * a * v + 2) * v + 2 * b);
    v -= off;
    if (Math.abs(off) <= 1e-9 * v) break;
  }
  return Math.max(v, 0);
}

/** Seconds from the start of a course to its end, from a standstill. `null` if that takes a day. */
export function secondsFor({ points }: Course, pace: Pace): number | null {
  let seconds = 0;
  let speed = 0;
  let at = points[0]?.distance_m ?? 0;
  for (let i = 1; i < points.length; ) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const run = b.distance_m - a.distance_m;
    if (at >= b.distance_m || run <= 0) {
      i++;
      continue;
    }
    speed = speedAfter(speed, ((b.elevation_m - a.elevation_m) / run) * 100, STEP_S, pace);
    at += speed * STEP_S;
    seconds += STEP_S;
    if (seconds > LONGEST_S) return null;
  }
  return seconds;
}

/** `14 min`, `50 min`, `1 h 25 min`: no more exact than such a guess can be. */
export function formatAbout(seconds: number): string {
  const minutes = seconds / 60;
  const step = minutes < 20 ? 1 : 5;
  const whole = Math.max(1, Math.round(minutes / step) * step);
  if (whole < 60) return `${whole} min`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)} h${rest > 0 ? ` ${rest} min` : ''}`;
}
