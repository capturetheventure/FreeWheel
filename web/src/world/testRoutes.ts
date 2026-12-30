import type { BiomeName } from '../net/protocol';
import { Route } from '../route/route';

/** Two straights 24 m apart joined by a hairpin, climbing 8 %. For tests. */
export function switchback(): Route {
  const points = [];
  for (let d = 0; d <= 640; d += 5) {
    const bend = Math.PI * 12;
    let x = 0;
    let y = d;
    if (d > 300 && d <= 300 + bend) {
      const a = (d - 300) / 12;
      x = 12 - 12 * Math.cos(a);
      y = 300 + 12 * Math.sin(a);
    } else if (d > 300) {
      x = 24;
      y = 300 - (d - 300 - bend);
    }
    points.push({ distance_m: d, x_m: x, y_m: y, elevation_m: 900 + d * 0.08 });
  }
  return new Route({ id: 's', name: 's', total_distance_m: 640, is_loop: false, points });
}

/** Eight ramps of a mountain pass, 45 m apart, at 9 %. For tests. */
export function mountainPass(biome: BiomeName = 'countryside'): Route {
  const points = [];
  const ramp = 260;
  const radius = 22.5;
  const lap = ramp + Math.PI * radius;
  for (let d = 0; d <= lap * 8; d += 4) {
    const n = Math.floor(d / lap);
    const along = d - n * lap;
    const up = n % 2 === 0;
    let x = n * 2 * radius;
    let y = up ? Math.min(along, ramp) : ramp - Math.min(along, ramp);
    if (along > ramp) {
      const a = (along - ramp) / radius;
      x += radius - radius * Math.cos(a);
      y += (up ? 1 : -1) * radius * Math.sin(a);
    }
    points.push({ distance_m: d, x_m: x, y_m: y, elevation_m: 1200 + d * 0.09 });
  }
  const total = points.at(-1)!.distance_m;
  return new Route({ id: 'p', name: 'p', biome, total_distance_m: total, is_loop: false, points });
}

/** A long lap round one great empty place, all but level. For tests. */
export function plainLap(biome: BiomeName = 'countryside'): Route {
  const points = [];
  const radius = 950;
  const total = 2 * Math.PI * radius;
  for (let d = 0; d <= total; d += 10) {
    const a = d / radius;
    points.push({ distance_m: d, x_m: radius * Math.sin(a), y_m: radius * Math.cos(a), elevation_m: 400 + 6 * Math.sin(a) });
  }
  points.push({ ...points[0]!, distance_m: total });
  return new Route({ id: 'l', name: 'l', biome, total_distance_m: total, is_loop: true, points });
}

type Place = [x: number, y: number, z: number];

/** Straight from place to place, with a point every 10 m, as the bridge sends it. For tests. */
export function straightLines(corners: readonly Place[], biome: BiomeName = 'countryside', loop = false): Route {
  const points = [];
  let distance = 0;
  for (let i = 0; i + 1 < corners.length; i++) {
    const [[ax, ay, az], [bx, by, bz]] = [corners[i]!, corners[i + 1]!];
    const length = Math.hypot(bx - ax, by - ay);
    const pieces = Math.max(1, Math.round(length / 10));
    for (let k = i === 0 ? 0 : 1; k <= pieces; k++) {
      const t = k / pieces;
      points.push({
        distance_m: distance + length * t, x_m: ax + (bx - ax) * t, y_m: ay + (by - ay) * t, elevation_m: az + (bz - az) * t,
      });
    }
    distance += length;
  }
  return new Route({ id: 'c', name: 'c', biome, total_distance_m: distance, is_loop: loop, points });
}

/** Round a block and across its own road, `over` metres higher than the first time. For tests. */
export const crossing = (over: number, biome: BiomeName = 'countryside'): Route =>
  straightLines([[0, 0, 50], [0, 500, 60], [300, 500, 60], [300, 200, 56 + over / 2], [-400, 230, 54 + over * 1.35]], biome);

/** Nine kilometres over hills, bending this way and that; another one for each number. For tests. */
export function wandering(number: number, biome: BiomeName): Route {
  let dice = number;
  const random = () => (dice = (dice * 1103515245 + 12345) % 2147483648) / 2147483648;
  const wild = 0.05 + 0.15 * random();
  const points = [];
  let [x, y, z, heading, bend, grade] = [0, 0, 1000, 0, 0, 0];
  for (let d = 0; d < 9000; d += 10) {
    points.push({ distance_m: d, x_m: x, y_m: y, elevation_m: z });
    bend = bend * 0.93 + (random() - 0.5) * wild;
    heading += bend;
    grade = Math.min(Math.max(grade * 0.98 + (random() - 0.5) * 0.008, -0.1), 0.1);
    x += Math.sin(heading) * 10;
    y += Math.cos(heading) * 10;
    z += grade * 10;
  }
  return new Route({ id: 'w', name: 'w', biome, total_distance_m: 8990, is_loop: false, points });
}
