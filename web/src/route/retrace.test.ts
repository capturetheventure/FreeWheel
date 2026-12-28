import { describe, expect, it } from 'vitest';
import type { RouteLoaded, RoutePoint } from '../net/protocol';
import { atOnce } from '../world/slices';
import { BIOMES } from '../world/biomes';
import { createGround } from '../world/ground';
import { createRoad } from '../world/road';
import { roadHeight } from '../world/road/shape';
import { planRoadside } from '../world/roadside/plan';
import type { WorldTextures } from '../world/textures';
import { asOneRoad } from './retrace';
import { Route } from './route';

type Line = [x: number, y: number, z: number][];

/** Points 10 m apart along a line, each a little off, as a GPS has them. */
function survey(corners: Line, { loop = false, off = 0 } = {}): Route {
  const points: RoutePoint[] = [];
  let distance = 0;
  corners.forEach(([x, y, z], i) => {
    const [px, py, pz] = corners[i - 1] ?? [x, y, z];
    const length = Math.hypot(x - px, y - py);
    const pieces = Math.max(1, Math.round(length / 10));
    for (let k = i === 0 ? pieces : 1; k <= pieces; k++) {
      const t = k / pieces;
      const at = distance + length * t;
      points.push({
        distance_m: at,
        x_m: px + (x - px) * t + off * Math.sin(at / 40),
        y_m: py + (y - py) * t + off * Math.cos(at / 31),
        elevation_m: pz + (z - pz) * t + off * 0.2 * Math.sin(at / 90),
        gradient: 0,
      } as RoutePoint);
    }
    distance += length;
  });
  const data: RouteLoaded = { id: 'x', name: 'x', total_distance_m: distance, is_loop: loop, points } as unknown as RouteLoaded;
  return asOneRoad(new Route(data));
}

/** Up a valley with a bend, round at the end, and back. */
const up: Line = [[0, 0, 100], [0, 600, 130], [300, 1000, 190]];
const outAndBack = (options = {}) => survey([...up, ...up.slice(0, -1).reverse()], options);
const textures = new Proxy({}, { get: () => ({ image: {}, isTexture: true }) }) as WorldTextures;
const roadOf = (route: Route) => atOnce(createRoad(route, textures, BIOMES[route.biome], 1300, 0));
const quads = (route: Route) => {
  const road = roadOf(route);
  let count = 0;
  road.object.traverse((o) => (count += (o as { geometry?: { getIndex(): { count: number } } }).geometry?.getIndex().count ?? 0));
  return count;
};

describe.each([['as planned', 0], ['as recorded', 1.5]])('an out-and-back %s', (_name, off) => {
  const route = outAndBack({ off });
  const half = route.length / 2;

  it('comes back on the road it went out on, facing the other way', () => {
    expect(route.retraces).toHaveLength(1);
    for (let back = 5; back < half; back += 50) {
      const now = route.sample(half + back);
      const { at, turned } = route.before(half + back)!;
      const then = route.sample(at);
      expect(turned).toBe(true);
      expect(Math.abs(at - (half - back))).toBeLessThan(6);
      expect(Math.hypot(now.east - then.east, now.north - then.north)).toBeLessThan(0.01);
      expect(now.elevation).toBeCloseTo(then.elevation, 3);
      expect(Math.cos(now.heading - then.heading)).toBeCloseTo(-1, 4);
      expect(now.gradient).toBeCloseTo(-then.gradient, 4);
    }
    expect(route.before(half - 40)).toBeNull();
  });

  it('never jumps', () => {
    let before = route.sample(0);
    for (let d = 1; d <= route.length; d++) {
      const here = route.sample(d);
      expect(Math.hypot(here.east - before.east, here.north - before.north)).toBeLessThan(1.6);
      expect(Math.abs(here.elevation - before.elevation)).toBeLessThan(0.3);
      before = here;
    }
  });

  it('is one road, with the ground at its edges where it belongs', () => {
    const once = quads(survey(up, { off }));
    expect(quads(route) / once).toBeLessThan(1.1);
    expect(roadHeight(route, half + 300, 1.7)).toBe(roadHeight(route, route.before(half + 300)!.at, -1.7));
    const ground = createGround(route);
    for (let d = 100; d < route.length - 100; d += 7) {
      const { east, north, elevation, heading } = route.sample(d);
      for (const across of [-4, 4]) {
        const y = ground.height(east + Math.cos(heading) * across, -north + Math.sin(heading) * across);
        expect(Math.abs(y - (elevation - 0.35))).toBeLessThan(0.15);
      }
    }
  });

  it('has its furniture once', () => {
    const { posts, fences } = planRoadside(route, createGround(route));
    for (const { at } of posts) expect(route.before(at)).toBeNull();
    for (const { from, to } of fences) expect(route.before((from + to) / 2)).toBeNull();
    expect(posts.length).toBeGreaterThan(10);
  });
});

it('puts up with a few bad points', () => {
  const route = outAndBack();
  const { length } = route;
  const points = Array.from({ length: Math.floor(length / 10) + 1 }, (_, i) => {
    const { east, north, elevation } = route.sample(i * 10);
    return { distance_m: i * 10, x_m: east + (i === 150 ? 11 : 0), y_m: north, elevation_m: elevation, gradient: 0 };
  });
  const bad = asOneRoad(new Route({ id: 'x', name: 'x', total_distance_m: length, is_loop: false, points } as unknown as RouteLoaded));
  expect(bad.retraces).toHaveLength(1);
});

it('ends where it began if it is a loop', () => {
  const route = outAndBack({ loop: true, off: 1.5 });
  const [start, end] = [route.sample(0), route.sample(route.length - 0.001)];
  expect(Math.hypot(end.east - start.east, end.north - start.north)).toBeLessThan(0.1);
});

const square: Line = [[0, 0, 100], [0, 400, 110], [400, 400, 120], [400, 0, 110], [0, 0, 100]];

it('rides later laps on the road of the first', () => {
  const route = survey([...square, ...square.slice(1), ...square.slice(1)], { off: 1 });
  const lap = route.length / 3;
  expect(route.retraces.every(({ turned }) => !turned)).toBe(true);
  for (const d of [lap + 200, lap + 1000, 2 * lap + 200, 2 * lap + 1000]) {
    expect(Math.abs(route.before(d)!.at - (d % lap))).toBeLessThan(6);
  }
});

it('comes back on the stem of a lollipop, and has a road of its own round the top', () => {
  const route = survey([[0, 0, 100], [0, 500, 110], [400, 900, 120], [-400, 900, 120], [0, 500, 110], [0, 0, 100]]);
  expect(route.retraces).toHaveLength(1);
  const { from, to, turned } = route.retraces[0]!;
  expect(turned).toBe(true);
  expect(to).toBe(route.length);
  expect(route.length - from).toBeGreaterThan(480);
  expect(route.length - from).toBeLessThan(530);
});

it.each<[string, Line]>([
  ['a crossing', [[0, 0, 100], [400, 400, 100], [400, 0, 100], [0, 400, 100]]],
  ['hairpins close together', [[0, 0, 100], [300, 0, 121], [300, 10, 122], [0, 10, 143], [0, 20, 144], [300, 20, 165]]],
  ['a loop', square],
  ['a road beside another', [[0, 0, 100], [600, 0, 100], [600, 30, 100], [0, 30, 100]]],
  ['a very short road', [[0, 0, 100], [0, 30, 100]]],
])('leaves %s alone', (name, line) => {
  expect(survey(line, { loop: name === 'a loop' }).retraces).toEqual([]);
});

describe('heights that went with the weather', () => {
  /** Out and back along one line, the heights on the way back up to `most` metres too high. */
  const drifted = (most: number) => {
    const corners: Line = [];
    for (let d = 0; d <= 4000; d += 100) {
      const x = d <= 2000 ? d : 4000 - d;
      corners.push([x, 80 * Math.sin(x / 300) + (d > 2000 ? 3 : 0), 100 + 0.02 * x + (d > 2000 ? most * Math.sin(((d - 2000) / 2000) * Math.PI) : 0)]);
    }
    return survey(corners);
  };

  it.each([0, 5, 12, 18])('are those of one road, up to %d m apart', (most) => {
    const route = drifted(most);
    expect(route.retraces).toHaveLength(1);
    const now = route.sample(route.length * 0.75);
    const then = route.sample(route.before(route.length * 0.75)!.at);
    expect(now.elevation).toBeCloseTo(then.elevation, 3);
  });

  it('are no reason to join the legs of a hairpin', () => {
    // 7 m apart, 9 % up: no such road is built, but a GPS may think so.
    const route = survey([[0, 0, 100], [0, 600, 154], [7, 600, 154.6], [7, 0, 208]]);
    const up = route.sample(200).elevation;
    const above = route.sample(1007).elevation;
    expect(above - up).toBeGreaterThan(60);
  });
});
