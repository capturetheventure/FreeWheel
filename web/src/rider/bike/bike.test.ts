import { Vector3 } from 'three/webgpu';
import { expect, it } from 'vitest';
import { measureBody } from '../rig/body';
import { fitBike, WHEEL_RADIUS } from '../rig/bikeFit';
import { BIKE_BONES, buildBike, derailleur } from './bikeGeometry';
import { GEARS } from '../rig/drivetrain';
import { beltPath, pitchRadius } from './chain';

const HEIGHTS = [1.5, 1.65, 1.8, 2.0];
const fits = HEIGHTS.map((heightM) => fitBike(measureBody({ heightM, build: 1 })));

it('has the geometry of a road bike in every size', () => {
  for (const fit of fits) {
    const wheelbase = fit.rearHub.z - fit.frontHub.z;
    expect(wheelbase).toBeGreaterThan(0.93);
    expect(wheelbase).toBeLessThan(1.06);
    expect(fit.rearHub.z).toBeCloseTo(-fit.frontHub.z, 9);
    expect(fit.frontHub.y).toBeCloseTo(WHEEL_RADIUS, 9);
    expect(fit.headTop.y).toBeGreaterThan(fit.headBottom.y + 0.05);
    expect(fit.saddle.y).toBeGreaterThan(fit.seatCluster.y);
  }
});

it('stands on the ground, not in it', () => {
  for (const fit of fits) {
    const { geometry } = buildBike(fit);
    geometry.computeBoundingBox();
    expect(geometry.boundingBox!.min.y).toBeCloseTo(0, 3);
    expect(Math.max(...new Set(geometry.getAttribute('skinIndex').array))).toBeLessThan(BIKE_BONES.length);
  }
});

it('wraps the chain round the outside of both sprockets', () => {
  const big = { y: 0, z: 0, radius: 0.1, turns: 1 as const };
  const small = { y: 0, z: 0.4, radius: 0.03, turns: 1 as const };
  const path = beltPath([big, small], 0, 0.01);
  let length = 0;
  path.forEach((p, i) => (length += p.distanceTo(path[(i + 1) % path.length]!)));
  // The textbook length of an open belt.
  const slope = Math.asin(0.07 / 0.4);
  const expected = 2 * 0.4 * Math.cos(slope) + Math.PI * 0.13 + 2 * slope * 0.07;
  expect(length).toBeCloseTo(expected, 3);
  const centre = new Vector3();
  for (const p of path) {
    expect(p.distanceTo(centre)).toBeGreaterThan(0.0999);
  }
});

it('spaces the teeth 12.7 mm apart', () => {
  expect(2 * Math.PI * pitchRadius(50)).toBeCloseTo(50 * 0.0127, 2);
});

it('has a chain for every gear that touches both sprockets and stays clear of the road', () => {
  for (const fit of fits) {
    const { chains } = buildBike(fit);
    expect(chains).toHaveLength(GEARS.length);
    chains.forEach(({ points, links }, i) => {
      const { ring, cog } = GEARS[i]!;
      const nearest = (y: number, z: number) =>
        Math.min(...points.map((p) => Math.hypot(p.y - y, p.z - z)));
      expect(nearest(fit.crank.y, fit.crank.z)).toBeCloseTo(pitchRadius(ring), 3);
      expect(nearest(fit.rearHub.y, fit.rearHub.z)).toBeCloseTo(pitchRadius(cog), 3);
      expect(Math.min(...points.map((p) => p.y))).toBeGreaterThan(0.08);
      expect(links % 2).toBe(0);
      const { guide } = derailleur(fit, cog);
      const gap = guide.distanceTo(new Vector3(guide.x, fit.rearHub.y, fit.rearHub.z));
      expect(gap).toBeGreaterThan(pitchRadius(cog) + pitchRadius(11) + 0.004);
    });
  }
});
