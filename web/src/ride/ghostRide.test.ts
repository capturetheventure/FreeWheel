import { Vector3 } from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import type { GhostLoaded } from '../net/protocol';
import { createDemoRoute } from '../route/demoRoute';
import { Route } from '../route/route';
import type { RiderFrame } from '../rider/types';
import { GhostRide, ghostLine, ghostShare } from './ghostRide';

const route = new Route(createDemoRoute());

/** Rides 10 m/s for `seconds`, on a flat road. */
const ghost = (seconds: number, for_ride = 'now'): GhostLoaded => {
  const column = <T>(of: (s: number) => T) => Array.from({ length: seconds + 1 }, (_, s) => of(s));
  return {
    for_ride,
    ghost: {
      ...{ ride_id: 'then', started_at: '', distance_m: column((s) => s * 10) },
      ...{ cadence_rpm: column(() => 90), power_w: column(() => 200) },
    },
  };
};

function setup(message = ghost(3000)) {
  const frames: RiderFrame[] = [];
  let seen = 0;
  const figure = {
    update: vi.fn((frame: RiderFrame) => void frames.push({ ...frame, position: frame.position.clone() })),
    fade: (share: number) => void (seen = share),
  };
  const ride = new GhostRide(figure);
  ride.load(message);
  const camera = new Vector3(0, 500, 0);
  const look = (elapsed: number, more: { lapsBefore?: number; rideId?: string | null; riderAt?: number } = {}) => {
    const { lapsBefore = 0, rideId = 'now', riderAt = elapsed * 10 - lapsBefore + 20 } = more;
    const { east, north, elevation } = route.sample(riderAt);
    ride.update({
      ...{ dt: 1 / 60, route, rideId, ftpW: 200, rider: new Vector3(east, elevation, -north) },
      ...{ world: { roadHeight: () => 0, ridingLine: 1.7 }, ride: { elapsed, lapsBefore } },
    });
    ride.shade(camera, 1);
    return seen;
  };
  return { look, frames };
}

it('rides on the inner side of the rider, on either side of the road', () => {
  expect(ghostLine(1.7)).toBeCloseTo(0.7);
  expect(ghostLine(-1.7)).toBeCloseTo(-0.7);
});

it('is where the earlier ride was at the same time', () => {
  const { look, frames } = setup();
  expect(look(100)).toBeCloseTo(1);
  look(100 + 1 / 60);
  const { east, north, heading } = route.sample(1000);
  const line = new Vector3(east + Math.cos(heading) * 0.7, 0, -north + Math.sin(heading) * 0.7);
  expect(Math.hypot(frames[0]!.position.x - line.x, frames[0]!.position.z - line.z)).toBeLessThan(0.01);
  expect(frames[0]!.travelled).toBe(0); // it was put there
  expect(frames[1]!.travelled).toBeCloseTo(10 / 60, 1);
  expect(frames[1]).toMatchObject({ cadenceRpm: 90, powerW: 200 });
});

it('goes on into the next lap, also for a page that was opened there', () => {
  const [through, opened] = [setup(), setup()];
  const elapsed = (route.length + 300) / 10;
  through.look(elapsed);
  opened.look(elapsed, { lapsBefore: route.length });
  expect(opened.frames[0]!.position.distanceTo(through.frames[0]!.position)).toBeLessThan(0.01);
});

it('fades away where its ride ended', () => {
  const { look, frames } = setup(ghost(60));
  expect(look(60)).toBeCloseTo(1);
  const leaving = look(62);
  expect(leaving).toBeGreaterThan(0.3);
  expect(leaving).toBeLessThan(0.7);
  const { length } = frames;
  expect(look(65)).toBe(0);
  expect(frames).toHaveLength(length); // and costs nothing any more
});

it('is there for its own ride only', () => {
  const { look } = setup();
  expect(look(100, { rideId: null })).toBe(0);
  expect(look(100, { rideId: 'another' })).toBe(0);
  expect(setup({ for_ride: 'now', ghost: null }).look(100)).toBe(0);
  expect(look(100)).toBeGreaterThan(0);
});

it('gives way beside the rider, in front of the camera and far away', () => {
  const at = (fromRider: number, fromCamera = 20, overS = -1) =>
    ghostShare({ fromRider, fromCamera, overS });
  expect(at(10)).toBe(1);
  expect(at(1)).toBeLessThan(0.25);
  expect(at(1)).toBeGreaterThan(0);
  expect(at(10, 1.5)).toBe(0);
  expect(at(500)).toBe(0);
  expect(setup().look(100, { riderAt: 3000 })).toBe(0);
});
