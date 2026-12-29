import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { bindingFor, KEYS, keysOn, keyTable, type Action } from './keymap';
import type { AppModel, AppState } from './model';
import { nextBox, type Box } from './focus';
import { arrowsTurnCamera, perform, steeringTurnsCamera } from './perform';
import { rest } from './rest';

it('gives every key one job', () => {
  const keys = KEYS.flatMap((k) => k.keys);
  expect(new Set(keys).size).toBe(keys.length);
  expect(keys.every((key) => key === key.toLowerCase())).toBe(true);
  expect(new Set(KEYS.map((k) => k.action)).size).toBe(KEYS.length);
});

it('uses no letter that moves between keyboard layouts', () => {
  const moving = ['a', 'q', 'w', 'z', 'y', 'm'];
  // Mute is `M` everywhere, and nothing a remote has to send.
  const others = KEYS.filter((k) => k.action !== 'mute');
  expect(others.flatMap((k) => k.keys).filter((key) => moving.includes(key))).toEqual([]);
});

it('finds a key whatever the shift key or caps lock do', () => {
  expect(bindingFor('K')?.action).toBe('harder');
  expect(bindingFor('ArrowUp')?.action).toBe('up');
  expect(bindingFor('j')).toBeUndefined();
});

it('is documented in the README', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/ +/g, ' ');
  for (const row of keyTable()) expect(text).toContain(row);
});

function press(action: Action, state: Partial<AppState>): string[] {
  const calls: string[] = [];
  const model = new Proxy({} as AppModel, {
    get: (_, name: string) =>
      name === 'state'
        ? {
            session: 'riding',
            panel: null,
            summary: null,
            connection: { state: 'connected' },
            ...state,
          }
        : (...args: unknown[]) => void calls.push([name, ...args].join(' ')),
  });
  // There is no page here: moving between buttons finds none.
  vi.stubGlobal('document', { querySelector: () => null, documentElement: { dataset: {} } });
  perform(model, action);
  vi.unstubAllGlobals();
  return calls;
}

it('means something different while riding than in front of buttons', () => {
  expect(press('up', {})).toEqual(['adjust 1']);
  expect(press('down', {})).toEqual(['adjust -1']);
  expect(press('up', { session: 'paused' })).toEqual([]);
  expect(press('up', { panel: 'stop' })).toEqual([]);
  expect(press('select', {})).toEqual([]);
  expect(press('options', {})).toEqual(['openSettings riding']);
  expect(press('view', { session: 'not_started' })).toEqual(['openSettings picture']);
  expect(press('view', {})).toEqual(['openSettings now']);
});

it('shows the buttons of the ride with the first press of a remote, and presses none', () => {
  for (const action of ['left', 'right', 'select'] as const) {
    rest.begin();
    for (let t = 0; t < 10_000; t += 250) rest.update(250, { held: false, marked: false });
    expect(rest.resting).toBe(true);
    for (const shift of ['up', 'down', 'harder', 'easier'] as const) press(shift, {});
    expect(rest.resting).toBe(true);
    expect(press(action, {})).toEqual([]);
    expect(rest.resting).toBe(false);
  }
});

it('turns the camera with the keys for left and right, unless a button is to be chosen', () => {
  const state = (change: Partial<AppState>) =>
    ({ session: 'riding', panel: null, connection: { state: 'connected' }, ...change }) as AppState;
  // Riding, whatever was marked before; until a remote or Tab has marked a button of the ride.
  expect(arrowsTurnCamera(state({}), false, false)).toBe(true);
  expect(arrowsTurnCamera(state({}), true, false)).toBe(true);
  expect(arrowsTurnCamera(state({}), true, true)).toBe(false);
  // Buttons on screen: once up or down has moved the mark, all four directions move it.
  for (const change of [
    { session: 'not_started' }, { session: 'paused' }, { connection: { state: 'connecting' } },
  ] as Partial<AppState>[]) {
    expect(arrowsTurnCamera(state(change), false, true)).toBe(true);
    expect(arrowsTurnCamera(state(change), true, true)).toBe(false);
  }
  // In a panel, always.
  expect(arrowsTurnCamera(state({ panel: 'settings' }), false, true)).toBe(false);
  expect(arrowsTurnCamera(state({ panel: 'stop' }), true, true)).toBe(false);
});

it('turns the camera with a remote that steers where there is a road to look at', () => {
  const turns = (change: Partial<AppState>, marked = false) =>
    steeringTurnsCamera(
      { session: 'riding', panel: null, testing: false, connection: { state: 'connected' }, ...change } as AppState,
      marked,
    );
  expect(turns({})).toBe(true);
  expect(turns({ session: 'not_started', testing: true })).toBe(true);
  // Between buttons it moves the mark: many remotes have nothing else for left and right.
  expect(turns({}, true)).toBe(false);
  for (const session of ['not_started', 'paused'] as const) expect(turns({ session })).toBe(false);
  for (const panel of ['stop', 'settings'] as const) expect(turns({ panel })).toBe(false);
  expect(turns({ session: 'not_started', testing: true, panel: 'settings' })).toBe(false);
});

it('goes back one step at a time, and never ends a ride', () => {
  expect(press('back', { panel: 'stop', session: 'paused' })).toEqual(['open ']);
  expect(press('back', { session: 'paused' })).toEqual(['togglePause']);
  expect(press('back', {})).toEqual([]);
  expect(press('back', { session: 'not_started' })).toEqual([]);
  expect(press('menu', {})).toEqual(['togglePause']);
  expect(press('menu', { session: 'not_started' })).toEqual(['open devices']);
});

it('leaves the ride alone when there is none', () => {
  for (const action of ['finish', 'erg'] as const) {
    expect(press(action, { session: 'not_started' })).toEqual([]);
    expect(press(action, { connection: { state: 'connecting' } })).toEqual([]);
  }
});

it('moves to what is straight ahead', () => {
  const box = (left: number, top: number, width = 100, height = 40): Box => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
  });
  //  [0] [1]
  //  [ 2   ]
  //  [3]
  const boxes = [box(0, 0), box(110, 0), box(0, 50, 210), box(0, 100)];
  const from = (i: number, direction: 'up' | 'down' | 'left' | 'right') =>
    nextBox(
      boxes[i]!,
      boxes.map((b, j) => (i === j ? box(-9999, -9999) : b)),
      direction,
    );
  expect(from(0, 'right')).toBe(1);
  expect(from(1, 'down')).toBe(2);
  expect(from(2, 'down')).toBe(3);
  expect(from(3, 'up')).toBe(2);
  expect(nextBox(boxes[3]!, boxes.slice(0, 3), 'down')).toBe(-1);
});

it('tests the route from the start screen, and goes back with the same key or Esc', () => {
  expect(press('test', { session: 'not_started' })).toEqual(['testRoute']);
  const testing = { session: 'not_started', testing: true } as const;
  expect(press('test', testing)).toEqual(['leaveTest']);
  expect(press('back', testing)).toEqual(['leaveTest']);
  expect(press('view', testing)).toEqual(['openSettings picture']);
  expect(press('menu', testing)).toEqual(['openSettings picture']);
  expect(press('back', { ...testing, panel: 'settings' })).toEqual(['open ']);
  for (const action of ['harder', 'easier', 'pause', 'erg', 'finish', 'devices', 'routes'] as const) {
    expect(press(action, testing)).toEqual([]);
  }
});

it('shows with `?` only what works on the screen behind it, and closes with it again', () => {
  expect(press('keys', {})).toEqual(['open keys']);
  expect(press('keys', { panel: 'keys' })).toEqual(['open ']);
  expect(press('keys', { panel: 'devices' })).toEqual([]);
  expect(press('keys', { session: 'not_started', testing: true })).toEqual(['open keys']);
  const on = (...args: Parameters<typeof keysOn>) => keysOn(...args).map(({ label }) => label);
  expect(on('start', false)).toContain('`R`');
  expect(on('start', false)).not.toContain('`S`');
  expect(on('ride', false)).toContain('`E`');
  expect(on('ride', false)).not.toContain('`X`');
  expect(on('ride', true)).toContain('`X`');
  expect(on('ride', true)).not.toContain('`E`');
  // Whatever is on none of them would never be found.
  const screens = ['start', 'ride', 'paused', 'summary', 'test'] as const;
  const all = new Set(screens.flatMap((s) => [...on(s, true), ...on(s, false)]));
  expect(KEYS.filter(({ label }) => !all.has(label)).map(({ action }) => action)).toEqual(['keys']);
});
