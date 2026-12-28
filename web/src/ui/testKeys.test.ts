import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { RouteTest, type Control } from '../ride/routeTest';
import { emptySample } from '../route/route';
import { KEYS } from './keymap';
import { TEST_KEYS, testKeyDown, testKeyTable, testKeyUp, type KeyPress } from './testKeys';

const CONTROLS: Control[] = ['forward', 'back', 'left', 'right', 'slow'];
const press = (key: string, change: Partial<KeyPress> = {}): KeyPress => ({
  ...{ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false },
  ...change,
});

let test: RouteTest;
const held = () => CONTROLS.filter((control) => test.isHeld(control));
beforeEach(() => {
  test = new RouteTest();
  test.begin({ length: 9000, isLoop: true, wrap: (d) => d, sample: () => emptySample() }, 3000);
});

it('is documented in the README', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/ +/g, ' ');
  for (const row of testKeyTable()) expect(text).toContain(row);
});

it('gives every key one job, and leaves the way out and the view to the general keys', () => {
  const keys = TEST_KEYS.map(({ key }) => key);
  expect(new Set(keys).size).toBe(keys.length);
  const general = KEYS.filter((k) => ['test', 'back', 'view'].includes(k.action));
  expect(general.flatMap((k) => k.keys)).toEqual(['t', 'v', 'escape']);
  for (const { keys: taken } of general) for (const key of taken) expect(keys).not.toContain(key);
  expect(testKeyDown(test, press('Escape'))).toBe(false);
  expect(testKeyDown(test, press('t'))).toBe(false);
});

describe('holding', () => {
  it('lasts from pressing to letting go', () => {
    expect(testKeyDown(test, press('ArrowUp'))).toBe(true);
    expect(testKeyDown(test, press('ArrowRight'))).toBe(true);
    expect(testKeyDown(test, press('ArrowUp', { repeat: true }))).toBe(true);
    expect(held()).toEqual(['forward', 'right']);
    testKeyUp(test, { key: 'ArrowUp' });
    expect(held()).toEqual(['right']);
    testKeyUp(test, { key: 'x' });
    testKeyUp(test, { key: 'ArrowRight' });
    expect(held()).toEqual([]);
  });

  it('is slow with Shift, whichever is pressed first', () => {
    testKeyDown(test, press('ArrowUp'));
    testKeyDown(test, press('Shift', { shiftKey: true }));
    expect(held()).toEqual(['forward', 'slow']);
    testKeyUp(test, { key: 'Shift' });
    expect(held()).toEqual(['forward']);
    test.release();
    testKeyDown(test, press('ArrowDown', { shiftKey: true }));
    expect(held()).toEqual(['back', 'slow']);
  });

  it('ends with Command, after which macOS reports no more', () => {
    testKeyDown(test, press('ArrowUp'));
    expect(testKeyDown(test, press('Meta', { metaKey: true }))).toBe(false);
    expect(testKeyDown(test, press('ArrowUp', { metaKey: true }))).toBe(false);
    expect(held()).toEqual([]);
  });
});

it('jumps once, however long the key is held', () => {
  expect(testKeyDown(test, press('PageUp'))).toBe(true);
  expect(testKeyDown(test, press('PageUp', { repeat: true }))).toBe(true);
  expect(test.position).toBe(4000);
  testKeyDown(test, press('PageDown'));
  expect(test.position).toBe(3000);
  testKeyDown(test, press('Home'));
  expect(test.position).toBe(0);
  testKeyDown(test, press('End'));
  expect(test.position).toBe(8900);
});
