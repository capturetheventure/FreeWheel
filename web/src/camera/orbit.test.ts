import { describe, expect, it, vi } from 'vitest';
import { BEHIND_RIDER, CLICK_S, DISTANCE, LIFT, Orbit } from './orbit';

function run(orbit: Orbit, seconds: number, fps = 60): void {
  for (let i = 0; i < seconds * fps; i++) orbit.update(1 / fps);
}

describe('dragging', () => {
  it('follows the hand at once, and stays when let go', () => {
    const orbit = new Orbit();
    orbit.grab();
    orbit.drag(-200, 40, 800);
    const { yaw, lift } = orbit.placement;
    expect(yaw).toBeCloseTo(Math.PI / 4);
    expect(lift).toBeGreaterThan(BEHIND_RIDER.lift);
    orbit.letGo();
    run(orbit, 5);
    expect(orbit.placement).toMatchObject({ yaw, lift });
  });

  it('goes all the way round, in either direction', () => {
    for (const way of [-1, 1]) {
      const orbit = new Orbit();
      for (let i = 0; i < 160; i++) {
        orbit.drag(way * 10, 0, 800);
        expect(Math.abs(orbit.placement.yaw)).toBeLessThanOrEqual(Math.PI);
      }
      expect(orbit.placement.yaw).toBeCloseTo(0);
    }
  });

  it('keeps to its limits, and turns back from them without a delay', () => {
    const orbit = new Orbit();
    orbit.drag(0, 9999, 800);
    expect(orbit.placement.lift).toBe(LIFT.max);
    orbit.drag(0, -10, 800);
    expect(orbit.placement.lift).toBeLessThan(LIFT.max);
    orbit.drag(0, -9999, 800);
    expect(orbit.placement.lift).toBe(LIFT.min);
    orbit.zoom(100);
    expect(orbit.placement.distance).toBe(DISTANCE.max);
    orbit.zoom(0.001);
    expect(orbit.placement.distance).toBe(DISTANCE.min);
  });
});

describe('keys', () => {
  it.each([30, 60, 120])('turn while held, at the same pace at %i fps', (fps) => {
    const orbit = new Orbit();
    orbit.hold('right', true);
    run(orbit, 1, fps);
    expect(orbit.placement.yaw).toBeCloseTo(1.4, 1);
    orbit.hold('right', false);
    run(orbit, 1, fps);
    const { yaw } = orbit.placement;
    run(orbit, 1, fps);
    expect(orbit.placement.yaw).toBe(yaw);
  });

  it('turn a little even if they were let go before the next frame', () => {
    const orbit = new Orbit();
    orbit.hold('left', true);
    orbit.hold('left', false);
    run(orbit, 1);
    expect(orbit.placement.yaw).toBeLessThan(-0.05);
    expect(orbit.placement.yaw).toBeGreaterThan(-0.3);
  });

  it('turn a good deal at each click of a remote, and as far as it is held', () => {
    const turned = (heldS: number, fps = 60) => {
      const orbit = new Orbit();
      orbit.hold('right', true, CLICK_S);
      if (heldS > 0) run(orbit, heldS, fps);
      orbit.hold('right', false);
      run(orbit, 1, fps);
      return (orbit.placement.yaw * 180) / Math.PI;
    };
    for (const fps of [1, 5, 30, 120]) {
      expect(turned(0, fps)).toBeGreaterThan(20);
      expect(turned(0, fps)).toBeLessThan(32);
    }
    expect(turned(1)).toBeGreaterThan(80);
  });

  it('turn once more for each click, however quickly they come', () => {
    const turned = (clicks: number) => {
      const orbit = new Orbit();
      for (let i = 0; i < clicks; i++) {
        orbit.hold('right', true, CLICK_S);
        orbit.hold('right', false);
      }
      run(orbit, 3);
      return orbit.placement.yaw;
    };
    expect(turned(3) / turned(1)).toBeCloseTo(3, 1);
  });

  it('do nothing against each other', () => {
    const orbit = new Orbit();
    orbit.hold('right', true);
    orbit.hold('left', true);
    run(orbit, 1);
    expect(orbit.isDefault).toBe(true);
  });
});

describe('going back', () => {
  it('is eased, short and exact, and goes the short way', () => {
    const orbit = new Orbit();
    orbit.drag(-700, 200, 800);
    orbit.zoom(1.5);
    let before = orbit.placement.yaw;
    expect(before).toBeGreaterThan(2.5);
    orbit.reset();
    orbit.update(1 / 60);
    expect(orbit.placement.yaw).toBeGreaterThan(before * 0.8); // no jump
    for (let i = 0; i < 120; i++) {
      orbit.update(1 / 60);
      expect(orbit.placement.yaw).toBeLessThanOrEqual(before);
      before = orbit.placement.yaw;
    }
    expect(orbit.placement).toEqual(BEHIND_RIDER);
    expect(orbit.isDefault).toBe(true);
  });

  it('gives way to a hand and to a key', () => {
    for (const interrupt of [(o: Orbit) => o.grab(), (o: Orbit) => o.hold('left', true)]) {
      const orbit = new Orbit();
      orbit.drag(-400, 0, 800);
      orbit.reset();
      run(orbit, 0.1);
      interrupt(orbit);
      run(orbit, 0.1);
      orbit.release();
      orbit.letGo();
      run(orbit, 2);
      expect(orbit.placement.yaw).not.toBe(0);
    }
  });
});

it('remembers height and distance, but not the direction', () => {
  const remember = vi.fn();
  const orbit = new Orbit({ lift: 0.6, distance: 99 }, remember);
  expect(orbit.placement).toEqual({ yaw: 0, lift: 0.6, distance: DISTANCE.max });
  orbit.grab();
  orbit.drag(-100, 0, 800);
  expect(remember).not.toHaveBeenCalled();
  orbit.letGo();
  expect(remember).toHaveBeenLastCalledWith({ lift: 0.6, distance: DISTANCE.max });
  orbit.reset();
  expect(remember).toHaveBeenLastCalledWith(undefined);
  orbit.settle(); // on the way there is nothing to remember
  expect(remember).toHaveBeenCalledTimes(2);
});

describe('drifting', () => {
  const drifting = () => {
    const orbit = new Orbit();
    orbit.drifts = true;
    return orbit;
  };

  it('is slow and slight, and leaves the setting alone', () => {
    const orbit = drifting();
    let before = orbit.now();
    expect(before).toEqual(BEHIND_RIDER);
    let widest = 0;
    for (let i = 0; i < 60 * 300; i++) {
      orbit.update(1 / 60);
      const now = orbit.now();
      expect(Math.abs(now.yaw - before.yaw) * 60).toBeLessThan(0.02); // about a degree a second
      widest = Math.max(widest, Math.abs(now.yaw));
      expect(Math.abs(now.distance / BEHIND_RIDER.distance - 1)).toBeLessThan(0.04);
      before = now;
    }
    expect(widest).toBeGreaterThan(0.04);
    expect(widest).toBeLessThan(0.08);
    expect(orbit.isDefault).toBe(true);
  });

  it('stops where it is under a hand, and goes on gently afterwards', () => {
    const orbit = drifting();
    run(orbit, 9);
    orbit.grab();
    orbit.update(1 / 60);
    const held = orbit.now();
    run(orbit, 3);
    expect(orbit.now()).toEqual(held);
    orbit.drag(-80, 0, 800);
    expect(orbit.now().yaw - held.yaw).toBeCloseTo(Math.PI / 10); // the hand's move and no more
    orbit.letGo();
    const free = orbit.now();
    orbit.update(1 / 60);
    expect(Math.abs(orbit.now().yaw - free.yaw)).toBeLessThan(1e-4);
    run(orbit, 5);
    expect(orbit.now().yaw).not.toBeCloseTo(free.yaw, 3);
  });

  it('eases out when it is switched off', () => {
    const orbit = drifting();
    run(orbit, 9);
    let before = orbit.now().yaw;
    expect(before).toBeGreaterThan(0.03);
    orbit.drifts = false;
    for (let i = 0; i < 240; i++) {
      orbit.update(1 / 60);
      expect(Math.abs(orbit.now().yaw - before)).toBeLessThan(0.004);
      before = orbit.now().yaw;
    }
    expect(orbit.now()).toEqual(BEHIND_RIDER);
  });

  it('is off unless asked for', () => {
    const orbit = new Orbit();
    run(orbit, 20);
    expect(orbit.now()).toEqual(BEHIND_RIDER);
  });
});
