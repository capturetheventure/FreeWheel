import { Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { ChaseCamera, type ChaseTarget } from './chaseCamera';
import { BEHIND_RIDER, DISTANCE, LIFT, type Placement } from './orbit';

const flat = () => 0;
const target = (change: Partial<ChaseTarget> = {}): ChaseTarget => ({
  dt: 1 / 60, position: new Vector3(), heading: 0, gradient: 0, groundHeight: () => -0.35, ...change,
});
function chaseAt(change: Partial<ChaseTarget> = {}, width = 1600, height = 900): ChaseCamera {
  const chase = new ChaseCamera();
  chase.resize(width, height);
  chase.update(target(change));
  chase.camera.updateMatrixWorld();
  return chase;
}
const YAWS = Array.from({ length: 16 }, (_, i) => (i / 8 - 1) * Math.PI);
const placements = (): Placement[] =>
  YAWS.flatMap((yaw) =>
    [LIFT.min, BEHIND_RIDER.lift, 0.7, LIFT.max].flatMap((lift) =>
      [DISTANCE.min * 0.965, BEHIND_RIDER.distance, DISTANCE.max].map((distance) => ({ yaw, lift, distance })),
    ),
  );

it('is where it always was, as long as nobody moves it', () => {
  for (const [heading, gradient] of [[0, 0], [1.1, 0.09], [-2, -0.12]] as const) {
    const { camera } = chaseAt({ heading, gradient });
    const forward = new Vector3(Math.sin(heading), gradient, -Math.cos(heading));
    const eye = forward.clone().multiplyScalar(-5.6).add(new Vector3(0, 2.3, 0));
    const look = forward.clone().multiplyScalar(4).add(new Vector3(0, 1.1, 0)).sub(eye).normalize();
    expect(camera.position.distanceTo(eye)).toBeLessThan(1e-9);
    expect(camera.getWorldDirection(new Vector3()).distanceTo(look)).toBeLessThan(1e-9);
  }
});

it.each([['wide', 2400, 900], ['usual', 1600, 900], ['phone', 390, 844]])(
  'keeps the rider in a %s picture from every side, height and distance',
  (_, width, height) => {
    // Up to the helmet of the tallest rider there is, 210 cm.
    const body = [[0, 0, 0.9], [0, 0, -0.9], [0, 2.05, -0.2], [0.35, 1, -0.4], [-0.35, 1, -0.4]] as const;
    for (const gradient of [0, 0.1]) {
      for (const placement of placements()) {
        const { camera } = chaseAt({ placement, gradient }, width, height);
        for (const [x, y, z] of body) {
          const { x: across, y: up } = new Vector3(x, y - z * gradient, z).project(camera);
          expect(Math.max(Math.abs(across), Math.abs(up)), JSON.stringify(placement)).toBeLessThan(1);
        }
      }
    }
  },
);

describe('the ground', () => {
  // A cut: the road, then a bank that rises to a plateau.
  const cut = (top: number) => (x: number) => Math.min(Math.max((Math.abs(x) - 3) * 1.5, 0), top);

  it('stays below the camera, and out of the way of the rider', () => {
    for (const ground of [cut(2), cut(5), (x: number, z: number) => Math.sin(x * 2) + Math.cos(z)]) {
      for (const placement of placements()) {
        const { camera } = chaseAt({ placement, groundHeight: ground });
        const { x, y, z } = camera.position;
        expect(y).toBeGreaterThanOrEqual(ground(x, z) + 0.9 - 1e-9);
      }
    }
    for (const yaw of [Math.PI / 2, -Math.PI / 2]) {
      const ground = cut(4);
      const { position } = chaseAt({ placement: { ...BEHIND_RIDER, yaw }, groundHeight: ground }).camera;
      for (let share = 0.35; share < 1; share += 0.05) {
        expect(1.1 + (position.y - 1.1) * share).toBeGreaterThan(ground(position.x * share));
      }
    }
  });

  it('may fall away to the sea or be missing beside the road', () => {
    // A cliff road: rock on one side, 40 m down to the water on the other.
    const coast = (x: number) => (x < -4 ? Math.min((-x - 4) * 3, 20) : x > 4 ? -40 : 0);
    for (const placement of placements()) {
      const { camera } = chaseAt({ placement, groundHeight: coast });
      expect(camera.position.y).toBeGreaterThanOrEqual(coast(camera.position.x) + 0.9 - 1e-9);
      if (Math.sin(placement.yaw) < 0) {
        // On the sea's side it stays level with the rider.
        const open = chaseAt({ placement, groundHeight: () => -Infinity }).camera.position;
        expect(camera.position.distanceTo(open)).toBeLessThan(1e-9);
        expect(open.y).toBeGreaterThan(1);
      }
    }
    // A causeway: the water is just below the road.
    for (const placement of placements()) {
      const { camera } = chaseAt({ placement, gradient: 0.1, groundHeight: () => -0.5 });
      expect(camera.position.y).toBeGreaterThanOrEqual(0.4 - 1e-9);
    }
  });

  it('is climbed and left smoothly when a bank comes and goes', () => {
    const chase = new ChaseCamera();
    const placement = { ...BEHIND_RIDER, yaw: Math.PI / 2 };
    const position = new Vector3();
    let before: number | null = null;
    for (let i = 0; i < 600; i++) {
      position.z = -i / 6; // 36 km/h past a bank with a ramp of 8 m at each end
      const along = Math.min(Math.max(Math.min(i / 6 - 20, 80 - i / 6) / 8, 0), 1);
      chase.update(target({ position, placement, groundHeight: (x) => cut(4)(x) * along }));
      const { y } = chase.camera.position;
      if (before !== null) expect(Math.abs(y - before)).toBeLessThan(0.2);
      before = y;
    }
    expect(before).toBeCloseTo(2.3, 1);
  });
});

it('comes closer for a tree, not too close, and goes back slowly after it', () => {
  const chase = new ChaseCamera();
  const placement = { yaw: 1.5, lift: 0.2, distance: 12 };
  const away = () => chase.camera.position.distanceTo(new Vector3(0, 1.1, 0));
  const ride = (seconds: number, free: number) => {
    let most = 0;
    for (let i = 0; i < seconds * 60; i++) {
      const before = away();
      chase.update(target({ placement, freeSight: () => free }));
      if (before > 1.2) most = Math.max(most, Math.abs(away() - before));
    }
    return most;
  };
  chase.update(target({ placement }));
  expect(away()).toBeCloseTo(12);
  expect(ride(1, 0.5)).toBeLessThan(1);
  expect(away()).toBeCloseTo(6, 1);
  expect(ride(6, 1)).toBeLessThan(0.1);
  expect(away()).toBeCloseTo(12, 0);
  ride(1, 0.01);
  expect(away()).toBeCloseTo(DISTANCE.min, 1);
});

it('follows through a bend at the angle it was given', () => {
  const chase = new ChaseCamera();
  chase.resize(1600, 900);
  const placement = { yaw: 2, lift: 0.4, distance: 7 };
  const position = new Vector3();
  let heading = 3; // across the jump from π to -π
  let before: Vector3 | null = null;
  for (let i = 0; i < 600; i++) {
    if (i > 60 && i < 240) heading += 0.5 / 60;
    position.add(new Vector3(Math.sin(heading), 0, -Math.cos(heading)).multiplyScalar(8 / 60));
    const wrapped = heading > Math.PI ? heading - 2 * Math.PI : heading;
    chase.update(target({ position, heading: wrapped, placement, groundHeight: flat }));
    const offset = chase.camera.position.clone().sub(position);
    if (before) expect(offset.distanceTo(before)).toBeLessThan(0.07); // 7 m out at 0.5 rad/s
    expect(Math.hypot(offset.x, offset.z)).toBeCloseTo(7 * Math.cos(0.4), 5);
    before = offset;
  }
  const towards = heading + placement.yaw;
  const straight = new Vector3(-Math.sin(towards), 0, Math.cos(towards));
  expect(before!.setY(0).normalize().distanceTo(straight)).toBeLessThan(0.01);
});

it('poses behind the rider for a picture, and goes back to where it was', () => {
  const placement = { yaw: 3, lift: 1, distance: 4 };
  const chase = chaseAt({ placement });
  const [position, quaternion] = [chase.camera.position.clone(), chase.camera.quaternion.clone()];
  const putBack = chase.pose();
  expect(chase.camera.position.distanceTo(chaseAt().camera.position)).toBeLessThan(1e-9);
  putBack();
  expect(chase.camera.position.equals(position)).toBe(true);
  expect(chase.camera.quaternion.equals(quaternion)).toBe(true);
});
