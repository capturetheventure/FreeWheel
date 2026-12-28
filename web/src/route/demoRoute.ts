import type { RouteLoaded, RoutePoint } from '../net/protocol';

const POINT_SPACING_M = 10;

/**
 * A made-up hilly loop of about 4.5 km, in the wire format the backend will
 * use. The mock rider rides it, and so does the stand-in for today's bridge.
 */
export function createDemoRoute(): RouteLoaded {
  // Plan: a closed curve whose radius wobbles, so it bends both ways.
  const at = (t: number) => {
    const r =
      560 *
      (1 + 0.2 * Math.sin(2 * t + 0.6) + 0.14 * Math.sin(3 * t + 2.1) + 0.05 * Math.sin(7 * t));
    return { x: r * Math.cos(t), y: r * Math.sin(t) };
  };

  // Walk it in tiny steps to place points at equal distances.
  const steps = 40_000;
  const cumulative = new Float64Array(steps + 1);
  let previous = at(0);
  for (let i = 1; i <= steps; i++) {
    const p = at((i / steps) * 2 * Math.PI);
    cumulative[i] = cumulative[i - 1]! + Math.hypot(p.x - previous.x, p.y - previous.y);
    previous = p;
  }
  const total = cumulative[steps]!;
  const count = Math.round(total / POINT_SPACING_M);

  const origin = at(0);
  const base = elevation(0);
  const points: RoutePoint[] = [];
  let step = 0;
  for (let i = 0; i <= count; i++) {
    const distance = (i / count) * total;
    while (step < steps && cumulative[step]! < distance) step++;
    const p = i === count ? origin : at((step / steps) * 2 * Math.PI);
    points.push({
      distance_m: distance,
      x_m: p.x - origin.x,
      y_m: p.y - origin.y,
      elevation_m: 240 + elevation(i / count) - base,
    });
  }
  return {
    id: 'demo-loop',
    name: 'Demo loop',
    total_distance_m: total,
    is_loop: true,
    points,
  };
}

/** Height over one lap, `u` from 0 to 1. One main climb plus shorter ramps. */
function elevation(u: number): number {
  const a = 2 * Math.PI * u;
  return 24 * Math.sin(a - 1.2) + 11 * Math.sin(2 * a + 0.4) + 4.5 * Math.sin(5 * a + 1);
}
