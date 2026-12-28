import { describe, expect, it, vi } from 'vitest';
import cuttlebone from '../../../routes/data/cuttlebone-coast.gpx?raw';
import lantern from '../../../routes/data/lantern-head.gpx?raw';
import { readGpx } from '../net/mockGpx';
import { Route } from '../route/route';
import { createGround } from './ground';
import { shorelineOf } from './shoreline';

const shipped = (gpx: string, id: string) => new Route({ ...readGpx(gpx, id).route, id, biome: 'coast' });

describe.each([
  ['Cuttlebone Coast', shipped(cuttlebone, 'cuttlebone-coast')],
  ['Lantern Head', shipped(lantern, 'lantern-head')],
])('the shoreline from %s', (_, route) => {
  const shore = createGround(route).land.shore!;
  const from = shorelineOf(route, shore);

  it('is near where the road is low, and changes smoothly', () => {
    let before = from(0);
    for (let d = 0; d <= route.length; d += 2) {
      const here = from(d);
      expect(here.away).toBeGreaterThanOrEqual(0);
      expect(here.height).toBeGreaterThan(0);
      expect(Math.abs(here.side)).toBeLessThanOrEqual(1.0001);
      expect(Math.abs(here.away - before.away)).toBeLessThan(8); // of some 100, and the sound glides
      expect(Math.abs(here.side - before.side)).toBeLessThan(0.25);
      before = here;
    }
  });

  it('has the water on the side it says', () => {
    let right = 0;
    let clear = 0;
    for (let d = 10; d < route.length; d += 50) {
      const { side } = from(d);
      if (Math.abs(side) < 0.5) continue;
      const { east, north, heading } = route.sample(d);
      const out = 25 * Math.sign(side);
      const there = shore.inland(east + out * Math.cos(heading), -(north - out * Math.sin(heading)));
      clear++;
      if (there < shore.inland(east, -north)) right++;
    }
    expect(clear).toBeGreaterThan(10);
    expect(right / clear).toBeGreaterThan(0.95);
  });
});

it('asks the land only once for each place', () => {
  const route = shipped(lantern, 'lantern-head');
  const inland = vi.fn(() => 50);
  const from = shorelineOf(route, { level: 0, inland, rocky: () => 0 });
  from(105);
  const asked = inland.mock.calls.length;
  for (let i = 0; i < 100; i++) from(105 + i / 10);
  expect(inland.mock.calls.length).toBe(asked);
  // A lap later it is the same place.
  if (route.isLoop) expect(from(105 + route.length).height).toBeCloseTo(from(105).height);
});
