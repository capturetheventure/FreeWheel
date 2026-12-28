import { beforeEach, expect, it } from 'vitest';
import { Gestures, listenForGestures } from './gestures';
import { BEHIND_RIDER, Orbit } from './orbit';

let orbit: Orbit;
let gestures: Gestures;
beforeEach(() => {
  orbit = new Orbit();
  gestures = new Gestures(() => orbit, () => 800);
});
const tap = (x: number, at: number) => {
  gestures.down(1, x, 100, at);
  gestures.up(1, at + 60);
};
const settle = () => {
  for (let i = 0; i < 120; i++) orbit.update(1 / 60);
};

it('drags with one pointer, and ignores one that only passes over', () => {
  gestures.move(1, 500, 100);
  expect(orbit.isDefault).toBe(true);
  gestures.down(1, 100, 100, 0);
  gestures.move(1, 300, 100);
  expect(orbit.placement.yaw).toBeCloseTo(-Math.PI / 4);
  gestures.up(1, 500);
  gestures.move(1, 500, 100);
  expect(orbit.placement.yaw).toBeCloseTo(-Math.PI / 4);
});

it('goes closer when two fingers move apart, without turning', () => {
  gestures.down(1, 300, 300, 0);
  gestures.down(2, 500, 300, 10);
  gestures.move(1, 250, 300);
  gestures.move(2, 550, 300);
  expect(orbit.placement.distance).toBeCloseTo(BEHIND_RIDER.distance * (200 / 300));
  expect(orbit.placement.yaw).toBeCloseTo(0);
  // The finger that stays goes on dragging, from where it is.
  gestures.up(2, 400);
  gestures.move(1, 251, 300);
  expect(Math.abs(orbit.placement.yaw)).toBeLessThan(0.01);
});

it('goes back on a double tap, and only on that', () => {
  const turned = () => {
    orbit.drag(-200, 0, 800);
    gestures = new Gestures(() => orbit, () => 800);
  };
  turned();
  tap(100, 0);
  settle();
  expect(orbit.isDefault).toBe(false);
  tap(100, 900); // too late
  settle();
  expect(orbit.isDefault).toBe(false);
  tap(105, 1100);
  settle();
  expect(orbit.isDefault).toBe(true);

  turned();
  tap(100, 0);
  tap(300, 150); // somewhere else
  settle();
  expect(orbit.isDefault).toBe(false);

  turned();
  tap(100, 0);
  gestures.down(1, 100, 100, 150); // a tap, then a drag
  gestures.move(1, 160, 100);
  gestures.up(1, 250);
  settle();
  expect(orbit.isDefault).toBe(false);

  turned();
  for (const at of [0, 150]) {
    gestures.down(1, 100, 100, at); // two fingers
    gestures.down(2, 200, 100, at);
    gestures.up(1, at + 50);
    gestures.up(2, at + 50);
  }
  settle();
  expect(orbit.isDefault).toBe(false);
});

it('moves with the wheel, by any unit, and never far in one step', () => {
  gestures.wheel(100, 0, false);
  const byPixels = orbit.placement.distance;
  expect(byPixels).toBeGreaterThan(BEHIND_RIDER.distance);
  gestures.wheel(-100, 0, false);
  expect(orbit.placement.distance).toBeCloseTo(BEHIND_RIDER.distance);
  gestures.wheel(3, 1, false);
  expect(orbit.placement.distance).toBeGreaterThan(BEHIND_RIDER.distance);
  gestures.wheel(-1e6, 0, true);
  expect(orbit.placement.distance).toBeGreaterThanOrEqual(3.3);
});

it('lets go when the browser takes the finger away', () => {
  gestures.down(1, 100, 100, 0);
  gestures.cancel(1);
  gestures.cancel(1);
  orbit.hold('left', true);
  settle();
  expect(orbit.isDefault).toBe(false);
});

it('lets go when the pointer comes back without its button', () => {
  // Opening the browser's menu swallows the release.
  const picture = Object.assign(new EventTarget(), {
    clientWidth: 1200, clientHeight: 800, setPointerCapture: () => {},
  });
  listenForGestures(picture as unknown as HTMLElement, () => orbit);
  const pointer = (type: string, clientX: number, buttons: number) =>
    picture.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, buttons, clientX, clientY: 100 }));
  pointer('pointerdown', 100, 1);
  pointer('pointermove', 300, 1);
  const { yaw } = orbit.placement;
  expect(yaw).toBeCloseTo(-Math.PI / 4);
  pointer('pointermove', 700, 0);
  pointer('pointermove', 900, 1); // pressed elsewhere, and only passing over
  expect(orbit.placement.yaw).toBe(yaw);
});
