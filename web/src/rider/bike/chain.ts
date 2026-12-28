import { Vector3 } from 'three/webgpu';

export interface Pulley {
  y: number;
  z: number;
  radius: number;
  /** Which way the chain goes round it, seen from the bike's right: 1 as when pedalling. */
  turns: 1 | -1;
}

/**
 * The line a belt takes around pulleys, in order, as points in the plane `x`.
 * Seen from the right the bike faces right, so forward (-z) is this plane's
 * horizontal axis.
 */
export function beltPath(pulleys: Pulley[], x: number, arcStep = 0.3): Vector3[] {
  const n = pulleys.length;
  const flat = pulleys.map((p) => ({ h: -p.z, v: p.y, r: p.radius, s: p.turns }));
  // For each span: the unit direction of the straight run between two pulleys.
  const runs = flat.map((a, i) => {
    const b = flat[(i + 1) % n]!;
    const dh = b.h - a.h;
    const dv = b.v - a.v;
    const distance = Math.hypot(dh, dv);
    // Pedalling is clockwise seen from the right: the chain leaves with the
    // pulley on its right hand. `sin` accounts for unequal radii.
    const sin = (a.s * a.r - b.s * b.r) / distance;
    const angle = Math.atan2(dv, dh) - Math.asin(Math.min(Math.max(sin, -1), 1));
    return angle;
  });
  const points: Vector3[] = [];
  flat.forEach((pulley, i) => {
    const arriving = runs[(i - 1 + n) % n]!;
    const leaving = runs[i]!;
    // Clockwise means the heading decreases.
    let sweep = (arriving - leaving) * pulley.s;
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const steps = Math.max(1, Math.ceil(sweep / arcStep));
    for (let k = 0; k <= steps; k++) {
      const heading = arriving - (pulley.s * sweep * k) / steps;
      // The pulley's centre is on the right of a clockwise chain.
      points.push(
        new Vector3(
          x,
          pulley.v + Math.cos(heading) * pulley.r * pulley.s,
          -(pulley.h - Math.sin(heading) * pulley.r * pulley.s),
        ),
      );
    }
  });
  return points;
}

/** Radius a chain runs at on a sprocket: 12.7 mm between links. */
export function pitchRadius(teeth: number): number {
  return 0.0127 / (2 * Math.sin(Math.PI / teeth));
}
