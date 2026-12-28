import { describe, expect, it } from 'vitest';
import { emptySample } from '../route/route';
import { BEFORE_LAP_END_M, FrameMeter, RouteTest, SLOW_SPEED, TOP_SPEED } from './routeTest';

const road = (length: number, isLoop: boolean) => ({
  length,
  isLoop,
  wrap: (d: number) => (isLoop ? ((d % length) + length) % length : Math.min(Math.max(d, 0), length)),
  sample: () => emptySample(),
});

function begun(length = 5000, isLoop = true, at = 0): RouteTest {
  const test = new RouteTest();
  test.begin(road(length, isLoop), at);
  return test;
}

/** Runs for some seconds at a frame rate, and says how fast it ever was. */
function run(test: RouteTest, seconds: number, fps = 60): number {
  let most = 0;
  for (let i = 0; i < seconds * fps; i++) {
    test.update(1 / fps);
    most = Math.max(most, Math.abs(test.speed));
  }
  return most;
}

describe('speed', () => {
  it.each([30, 60, 120])('reaches 80 km/h in about two seconds and no more, at %i fps', (fps) => {
    const test = begun();
    test.hold('forward', true);
    run(test, 1, fps);
    expect(test.speed).toBeGreaterThan(TOP_SPEED * 0.4);
    expect(test.speed).toBeLessThan(TOP_SPEED * 0.75);
    run(test, 1.2, fps);
    expect(test.speed).toBeGreaterThan(TOP_SPEED * 0.97);
    expect(run(test, 5, fps)).toBeLessThanOrEqual(TOP_SPEED);
    expect(test.speed * 3.6).toBeCloseTo(80, 5);
  });

  it('stops within about a second of letting go, and stays there', () => {
    const test = begun();
    test.hold('forward', true);
    run(test, 4);
    test.hold('forward', false);
    run(test, 1.8);
    expect(test.speed).toBe(0);
    const { position } = test;
    run(test, 2);
    expect(test.position).toBe(position);
  });

  it('goes backward just as fast, and turns round without a jerk', () => {
    const test = begun(5000, true, 2000);
    test.hold('back', true);
    run(test, 4);
    expect(test.speed).toBeCloseTo(-TOP_SPEED, 5);
    expect(test.position).toBeLessThan(2000);
    test.hold('back', false);
    test.hold('forward', true);
    let before = test.speed;
    for (let i = 0; i < 300; i++) {
      test.update(1 / 60);
      expect(Math.abs(test.speed - before)).toBeLessThanOrEqual(30 / 60 + 1e-9);
      before = test.speed;
    }
    expect(test.speed).toBeCloseTo(TOP_SPEED, 5);
  });

  it('is slow on request, also when that comes at full speed', () => {
    const test = begun();
    test.hold('forward', true);
    test.hold('slow', true);
    expect(run(test, 5)).toBeCloseTo(SLOW_SPEED, 5);
    test.hold('slow', false);
    run(test, 4);
    test.hold('slow', true);
    run(test, 2);
    expect(test.speed).toBeCloseTo(SLOW_SPEED, 5);
  });

  it('stands still with both directions held, and with nothing held', () => {
    const test = begun();
    test.hold('forward', true);
    test.hold('back', true);
    expect(run(test, 1)).toBe(0);
    test.release();
    expect(run(test, 1)).toBe(0);
  });

  it('takes a long frame for a pause', () => {
    const test = begun();
    test.hold('forward', true);
    run(test, 4);
    const { position } = test;
    test.update(10);
    expect(test.position - position).toBeLessThan(6);
  });
});

describe('where the road goes', () => {
  it('continues over the end of a loop, and backward over its start', () => {
    const test = begun(1000, true, 990);
    test.hold('forward', true);
    run(test, 3);
    expect(test.position).toBeGreaterThan(1000);
    expect(test.speed).toBeGreaterThan(20);

    const back = begun(1000, true, 10);
    back.hold('back', true);
    run(back, 3);
    expect(back.position).toBeLessThan(0);
    expect(back.speed).toBeLessThan(-20);
    expect(back.relocations).toBe(1); // only for the beginning
  });

  it('brakes for both ends of another route and stops there', () => {
    const test = begun(400, false, 100);
    test.hold('forward', true);
    let before = 0;
    for (let i = 0; i < 60 * 40; i++) {
      test.update(1 / 60);
      expect(before - test.speed).toBeLessThan(1.2);
      before = test.speed;
      expect(test.position).toBeLessThanOrEqual(400);
    }
    expect(test.position).toBeCloseTo(400, 1);
    expect(test.speed).toBeCloseTo(0, 1);
    test.release();
    test.hold('back', true);
    run(test, 40);
    expect(test.position).toBeCloseTo(0, 1);
    expect(test.position).toBeGreaterThanOrEqual(0);
  });
});

describe('jumps', () => {
  it('goes a kilometre on or back, and tells the camera', () => {
    const test = begun(5000, true, 4500);
    test.hold('forward', true);
    run(test, 3);
    const { position, relocations } = test;
    test.jump('ahead');
    expect(test.position).toBeCloseTo(position + 1000);
    expect(test.speed).toBe(0);
    expect(test.relocations).toBe(relocations + 1);
    test.jump('behind');
    test.jump('behind');
    expect(test.position).toBeCloseTo(position - 1000);
  });

  it('stays on a route with ends', () => {
    const test = begun(2500, false, 2000);
    test.jump('ahead');
    expect(test.position).toBe(2500);
    test.jump('start');
    expect(test.position).toBe(0);
    test.jump('behind');
    expect(test.position).toBe(0);
    test.jump('end');
    expect(test.position).toBe(2500);
  });

  it('finds start and end of the lap it is in', () => {
    const test = begun(3000, true, 7000);
    test.jump('start');
    expect(test.position).toBe(6000);
    test.jump('end');
    expect(test.position).toBe(9000 - BEFORE_LAP_END_M);
    const before = begun(3000, true, -10);
    before.jump('start');
    expect(before.position).toBe(-3000);
  });
});

describe('coming and going', () => {
  it('does nothing before it begins and after it ends', () => {
    const test = new RouteTest();
    test.hold('forward', true);
    test.jump('ahead');
    run(test, 2);
    expect(test.position).toBe(0);

    test.begin(road(5000, true), 1200);
    expect(test.position).toBe(1200);
    run(test, 2); // the key was held all along
    expect(test.position).toBeGreaterThan(1200);
    test.end();
    expect(test.isHeld('forward')).toBe(false);
    const { position } = test;
    run(test, 2);
    expect(test.position).toBe(position);
  });

  it('begins at rest and looking ahead, wherever it was left', () => {
    const test = begun();
    test.hold('forward', true);
    test.hold('right', true);
    run(test, 1);
    test.end();
    test.begin(road(800, false), 9999);
    expect(test).toMatchObject({ position: 800, speed: 0, cadence: 0 });
    expect(test.camera.isDefault).toBe(true);
  });
});

describe('the rider', () => {
  it('pedals to go forward, faster at speed, and rests otherwise', () => {
    const test = begun(9000, true, 3000);
    test.hold('forward', true);
    test.hold('slow', true);
    run(test, 3);
    const slow = test.cadence;
    expect(slow).toBeGreaterThan(60);
    test.hold('slow', false);
    run(test, 4);
    expect(test.cadence).toBeGreaterThan(slow);
    expect(test.cadence).toBeLessThanOrEqual(110);
    test.release();
    test.update(1 / 60);
    expect(test.cadence).toBe(0); // rolling out
    test.hold('back', true);
    run(test, 3);
    expect(test.cadence).toBe(0);
  });
});

describe('looking round', () => {
  it('turns while held, stays, and comes back the short way', () => {
    const test = begun();
    test.hold('right', true);
    run(test, 1);
    expect(test.camera.placement.yaw).toBeGreaterThan(1);
    test.hold('right', false);
    run(test, 1);
    const { yaw } = test.camera.placement;
    run(test, 1);
    expect(test.camera.placement.yaw).toBeCloseTo(yaw, 5);

    test.hold('right', true);
    run(test, 2);
    expect(Math.abs(test.camera.placement.yaw)).toBeLessThanOrEqual(Math.PI);
    test.release();
    test.lookAhead();
    run(test, 2);
    expect(test.camera.placement.yaw).toBe(0);
  });
});

it('measures frames in half seconds', () => {
  const meter = new FrameMeter();
  let reports = 0;
  for (let i = 0; i < 60; i++) if (meter.frame(i === 40 ? 0.05 : 1 / 60)) reports++;
  expect(reports).toBe(2);
  expect(meter.slowest).toBeCloseTo(50);
  expect(meter.fps).toBeGreaterThan(50);
  expect(meter.fps).toBeLessThan(60);
});
