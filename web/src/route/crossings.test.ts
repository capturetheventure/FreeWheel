import { describe, expect, it } from 'vitest';
import { corridorOf, ROAD_CLEARANCE, ROAD_HALF_WIDTH } from '../world/dimensions';
import { createGround } from '../world/ground';
import { hash2 } from '../world/noise';
import { roadHeight } from '../world/road/shape';
import { crossing, straightLines } from '../world/testRoutes';
import { BRIDGE_FROM, findMeetings, type Meeting } from './crossings';
import { asOneRoad } from './retrace';
import { emptySample, type Route } from './route';

const riseAt = (route: Route) => {
  const [{ first, at }] = findMeetings(route) as [Meeting];
  return route.sample(at).elevation - route.sample(first).elevation;
};

it('finds where a road crosses itself, once each', () => {
  const [meeting, ...more] = findMeetings(crossing(0));
  expect(more).toEqual([]);
  expect(meeting!.first).toBeCloseTo(213, 0);
  expect(meeting!.at).toBeCloseTo(1400, 0);
  expect(findMeetings(straightLines([[0, 0, 0], [500, 0, 0], [500, 500, 0]]))).toEqual([]);
});

describe.each([0, 1, -1.5, 3, 4])('a crossing surveyed %d m apart', (over) => {
  const before = crossing(over);
  const route = asOneRoad(crossing(over));
  const [{ first, at }] = findMeetings(route) as [Meeting];

  it('is one junction', () => {
    expect(route.crossings).toHaveLength(1);
    expect(Math.abs(riseAt(route))).toBeLessThan(0.01);
  });

  it('has the later road pass over the surface of the first, just below it', () => {
    const [mine, theirs] = [emptySample(), emptySample()];
    for (let d = -ROAD_HALF_WIDTH; d <= ROAD_HALF_WIDTH; d += 0.8) {
      for (const across of [-3.2, -1.7, 0, 1.7, 3.2]) {
        route.sample(at + d, mine);
        const x = mine.east + Math.cos(mine.heading) * across;
        const y = mine.north - Math.sin(mine.heading) * across;
        route.sample(first, theirs);
        const along = (x - theirs.east) * Math.sin(theirs.heading) + (y - theirs.north) * Math.cos(theirs.heading);
        const out = (x - theirs.east) * Math.cos(theirs.heading) - (y - theirs.north) * Math.sin(theirs.heading);
        if (Math.abs(out) > ROAD_HALF_WIDTH) continue;
        route.sample(first + along, theirs);
        const below = theirs.elevation + roadHeight(route, first + along, out) - mine.elevation - roadHeight(route, at + d, across);
        expect(below).toBeGreaterThan(0.005);
        expect(below).toBeLessThan(0.04);
      }
    }
  });

  it('is reached without a step, on a slope that goes with the height', () => {
    let last = route.sample(at - 300);
    for (let d = at - 299; d < at + 200; d++) {
      const here = route.sample(d);
      const rise = here.elevation - last.elevation;
      expect(Math.abs(rise)).toBeLessThan(0.12);
      expect(Math.abs(rise - (here.gradient + last.gradient) / 2)).toBeLessThan(0.01);
      for (const across of [-3, 0, 3]) {
        const step = here.elevation + roadHeight(route, d, across) - last.elevation - roadHeight(route, d - 1, across);
        expect(Math.abs(step)).toBeLessThan(0.17);
      }
      last = here;
    }
  });

  it('changes next to nothing further away', () => {
    for (const d of [0, 600, route.length]) expect(route.sample(d).elevation).toBeCloseTo(before.sample(d).elevation, 1);
  });

  it('leaves the ground below the asphalt', () => {
    const ground = createGround(route);
    for (let d = at - 40; d < at + 40; d++) {
      const { east, north, elevation, heading } = route.sample(d);
      for (const across of [-ROAD_HALF_WIDTH, 0, ROAD_HALF_WIDTH]) {
        const height = ground.height(east + Math.cos(heading) * across, -north + Math.sin(heading) * across);
        const road = elevation + roadHeight(route, d, across);
        expect(road - height).toBeGreaterThan(0.02);
        expect(road - height).toBeLessThan(2 * ROAD_CLEARANCE + 0.2);
      }
    }
  });
});

it('keeps a road above another where there is room for a bridge', () => {
  const route = asOneRoad(crossing(BRIDGE_FROM + 3));
  expect(route.crossings).toEqual([]);
  expect(riseAt(route)).toBeGreaterThan(BRIDGE_FROM);
  const { first } = findMeetings(route)[0]!;
  const { east, north, elevation } = route.sample(first);
  expect(createGround(route).height(east + corridorOf(3.2) / 2, -north)).toBeCloseTo(elevation - ROAD_CLEARANCE, 0);
});

it('has all of many crossings fit, also close to each other', () => {
  // Three streets one way, then three the other way, each lap a little higher.
  const line: [number, number, number][] = [];
  for (let i = 0; i < 3; i++) line.push([i * 80, i % 2 ? 260 : 0, 30 + i], [i * 80, i % 2 ? 0 : 260, 30.6 + i]);
  for (let i = 0; i < 3; i++) line.push([i % 2 ? -60 : 260, 50 + i * 80, 34 - i], [i % 2 ? 260 : -60, 50 + i * 80, 33.5 - i]);
  const route = asOneRoad(straightLines(line));
  const meetings = findMeetings(route);
  expect(meetings.length).toBeGreaterThanOrEqual(9);
  for (const { first, at } of meetings) {
    expect(Math.abs(route.sample(at).elevation - route.sample(first).elevation)).toBeLessThan(0.15);
  }
});

describe('over hilly land', () => {
  const land = (x: number, y: number) => 100 + 30 * (Math.sin(x / 300) + Math.sin(y / 260 + 1));
  const over = (places: [number, number][]) => asOneRoad(straightLines(places.map(([x, y]) => [x, y, land(x, y)])));
  /** Lines with a place every 20 m or so. */
  const along = (corners: readonly (readonly [number, number])[]) =>
    corners.flatMap(([x, y], i): [number, number][] => {
      const [fromX, fromY] = corners[Math.max(i - 1, 0)]!;
      const parts = Math.max(1, Math.round(Math.hypot(x - fromX, y - fromY) / 20));
      return Array.from({ length: parts }, (_, k) => [fromX + ((x - fromX) * (k + 1)) / parts, fromY + ((y - fromY) * (k + 1)) / parts]);
    });
  const expectOneSurface = (route: Route) => {
    let last = route.sample(0);
    for (let d = 0.5; d < route.length; d += 0.5) {
      const here = route.sample(d);
      expect(Math.abs(here.elevation - last.elevation)).toBeLessThan(0.2);
      last = here;
      const before = route.before(d);
      if (!before) continue;
      const off = here.elevation + roadHeight(route, d, 0) - route.sample(before.at).elevation - roadHeight(route, before.at, 0);
      expect(Math.abs(off)).toBeLessThan(0.05);
    }
  };
  /** Share of what comes after a distance that has a road of its own. */
  const ownAfter = (route: Route, from: number) => {
    let [own, all] = [0, 0];
    for (let d = from; d < route.length; d += 2, all++) if (!route.before(d)) own++;
    return own / all;
  };

  it('has no step where two junctions are close together, or the road bends right after one', () => {
    const places: [number, number][] = [];
    let [x, y, heading] = [0, 0, 0];
    for (let i = 0; i < 2000; i++) {
      places.push([x, y]);
      heading += (hash2(i, 1, 4) - 0.5) * 0.8;
      if (Math.hypot(x, y) > 700) heading = Math.atan2(-y, -x) + hash2(i, 2, 4) - 0.5;
      x += Math.cos(heading) * 10;
      y += Math.sin(heading) * 10;
    }
    const route = over(places);
    expect(route.crossings.length).toBeGreaterThan(30);
    expectOneSurface(route);
  });

  it('uses one road for many laps of a block, at the start of each as well', () => {
    const corners: [number, number][] = [[0, 0]];
    for (let lap = 0; lap < 12; lap++) {
      for (const [corner, [x, y]] of ([[120, 0], [120, 120], [0, 120], [0, 0]] as const).entries()) {
        corners.push([x + 4 * hash2(lap, corner, 1), y + 4 * hash2(lap, corner, 2)]);
      }
    }
    const route = over(along(corners));
    expect(ownAfter(route, 490)).toBeLessThan(0.08);
    expectOneSurface(route);
  });

  it('uses one road for a hill ridden again and again, at both ends as well', () => {
    const ends = Array.from({ length: 12 }, (_, i): [number, number] => [i % 2 ? 800 : 0, 3 * hash2(i, 1, 3)]);
    const route = over(along(ends));
    expect(ownAfter(route, 810)).toBeLessThan(0.06);
    expectOneSurface(route);
  });
});

it.each([['on another lap', false], ['on the way back', true]])('has one road surface at a junction %s', (_, back) => {
  const height = (x: number, y: number) => 50 + 0.05 * x + 0.03 * y;
  const lap = [[0, 0], [0, 600], [300, 600], [300, 300], [-400, 300], [-400, 0]] as const;
  const again = back ? lap.toReversed().slice(1) : [[0, 0] as const, ...lap.slice(1)];
  const route = asOneRoad(straightLines([...lap, ...again].map(([x, y]) => [x, y, height(x, y)])));
  expect(route.crossings.length).toBeGreaterThan(0);
  const { at } = route.crossings[0]!;
  let seen = 0;
  for (let d = at + 100; d < route.length; d += 0.5) {
    const before = route.before(d);
    if (!before || Math.abs(before.at - at) > 30) continue;
    seen++;
    const off = route.sample(d).elevation + roadHeight(route, d, 0) - route.sample(before.at).elevation - roadHeight(route, before.at, 0);
    expect(Math.abs(off)).toBeLessThan(0.05);
  }
  expect(seen).toBeGreaterThan(50);
});

it('meets itself across the line of a loop as well', () => {
  const route = asOneRoad(straightLines([[0, 0, 10], [0, 300, 10], [200, 300, 12], [200, 20, 12], [-200, 20, 12], [-200, 0, 10], [0, 0, 10]], 'countryside', true));
  let last = route.sample(-60);
  for (let d = -59; d < 60; d++) {
    const here = route.sample(d);
    expect(Math.abs(here.elevation - last.elevation)).toBeLessThan(0.2);
    last = here;
  }
});

describe('corners', () => {
  const block = () => straightLines([[0, 0, 5], [0, 200, 5], [120, 200, 5], [120, 60, 5]]);
  const tightest = (route: Route) => {
    let most = 0;
    for (let d = 10; d < route.length - 10; d++) most = Math.max(most, Math.abs(route.curvature(d)));
    return 1 / most;
  };

  it('are wide enough for the inside of the road', () => {
    expect(tightest(block())).toBeLessThan(6);
    expect(tightest(asOneRoad(block()))).toBeGreaterThan(7.5);
  });

  it('stay where they are', () => {
    const route = asOneRoad(block());
    for (const [d, x, y] of [[200, 0, 200], [320, 120, 200]] as const) {
      const { east, north } = route.sample(d);
      expect(Math.hypot(east - x, north - y)).toBeLessThan(6);
    }
    expect(route.sample(100).east).toBeCloseTo(0, 6);
  });

  it('are left alone where the bend is wide enough already, and where the route turns round', () => {
    const wide = straightLines([[0, 0, 5], [0, 200, 5], [40, 280, 5], [120, 320, 5]]);
    const same = straightLines([[0, 0, 5], [0, 200, 5], [40, 280, 5], [120, 320, 5]]);
    wide.roundCorners();
    const back = straightLines([[0, 0, 5], [0, 200, 5], [0, 0, 5]]);
    back.roundCorners();
    for (let d = 0; d < 360; d += 7) expect(wide.sample(d)).toEqual(same.sample(d));
    expect(back.sample(200).north).toBeCloseTo(200, 6);
  });
});
