import { expect, it, vi } from 'vitest';
import { LOOKS } from '../world/look/looks';
import { TIERS } from '../world/look/quality';
import { DEFAULT_KIT, KITS } from '../rider/kit';
import { KIT_CHOICES, LOOK_CHOICES, QUALITY_CHOICES, ViewSettings } from './view';

const LOUD = { volume: 70, muted: false };

function memory(initial: Record<string, string> = {}) {
  const items = { ...initial };
  return {
    items,
    getItem: (key: string) => items[key] ?? null,
    setItem: (key: string, value: string) => void (items[key] = value),
  };
}

it('remembers what was chosen, and tells whoever shows it', () => {
  const store = memory();
  const view = new ViewSettings(store);
  expect(view.current).toEqual({ look: 'route', quality: 'auto', kit: 'blue', ...LOUD });
  const listener = vi.fn();
  view.subscribe(listener);
  view.choose({ look: 'golden' });
  view.choose({ quality: 'low' });
  expect(listener).toHaveBeenCalledTimes(2);
  expect(new ViewSettings(store).current).toEqual({ look: 'golden', quality: 'low', kit: 'blue', ...LOUD });
});

it('lets the address come first, without saving it', () => {
  const store = memory();
  new ViewSettings(store).choose({ look: 'golden', quality: 'low' });
  const view = new ViewSettings(store, { look: 'neutral' });
  expect(view.current).toEqual({ look: 'neutral', quality: 'low', kit: 'blue', ...LOUD });
  view.choose({ quality: 'high' });
  expect(view.current.look).toBe('neutral');
  expect(new ViewSettings(store).current).toEqual({ look: 'golden', quality: 'high', kit: 'blue', ...LOUD });
  // Choosing here still does something.
  view.choose({ look: 'morning' });
  expect(view.current.look).toBe('morning');
});

it('survives damaged, foreign and blocked storage', () => {
  for (const saved of ['{', '7', '"x"', '{"look":"toString","quality":3}']) {
    const view = new ViewSettings(memory({ 'freewheel.view': saved }));
    expect(view.current).toEqual({ look: 'route', quality: 'auto', kit: 'blue', ...LOUD });
  }
  const full = { getItem: () => null, setItem: () => { throw new Error('full'); } };
  const view = new ViewSettings(full);
  view.choose({ look: 'golden' });
  expect(view.current.look).toBe('golden');
  expect(new ViewSettings(null).current.look).toBe('route');
});

it('takes the afternoon for a choice only if somebody has made it', () => {
  // Until there was a light for each route, it was saved along with any other choice.
  const store = memory({ 'freewheel.view': '{"look":"day","volume":30}' });
  const view = new ViewSettings(store);
  expect(view.current).toMatchObject({ look: 'route', volume: 30 });
  view.choose({ look: 'day' });
  expect(new ViewSettings(store).current.look).toBe('day');
  view.choose({ look: 'route' });
  expect(new ViewSettings(store).current.look).toBe('route');
});

it('offers only what the world knows', () => {
  for (const { value } of LOOK_CHOICES) if (value !== 'route') expect(LOOKS).toHaveProperty(value);
  for (const { value } of QUALITY_CHOICES) if (value !== 'auto') expect(TIERS).toHaveProperty(value);
});

it('remembers the kit beside the look, also for those who chose a view before there were kits', () => {
  const store = memory({ 'freewheel.view': '{"look":"golden","quality":"low"}' });
  const view = new ViewSettings(store);
  expect(view.current).toEqual({ look: 'golden', quality: 'low', kit: 'blue', ...LOUD });
  view.choose({ kit: 'green' });
  expect(new ViewSettings(store).current).toEqual({ look: 'golden', quality: 'low', kit: 'green', ...LOUD });
  const unknown = memory({ 'freewheel.view': '{"kit":"constructor"}' });
  expect(new ViewSettings(unknown).current.kit).toBe('blue');
});

it('offers every kit once, each with its own name, design and frame', () => {
  expect(KIT_CHOICES.map(({ value }) => value)).toEqual(Object.keys(KITS));
  expect(KITS.blue.kit).toBe(DEFAULT_KIT);
  const all = Object.values(KITS);
  for (const distinct of [
    all.map(({ name }) => name), all.map(({ kit }) => kit.design), all.map(({ kit }) => kit.frame),
  ]) {
    expect(new Set<unknown>(distinct).size).toBe(all.length);
  }
});

it('remembers the volume and being muted, and takes no nonsense for either', () => {
  const store = memory();
  const view = new ViewSettings(store);
  view.choose({ volume: 30 });
  view.choose({ muted: true });
  expect(new ViewSettings(store).current).toMatchObject({ volume: 30, muted: true, look: 'route' });
  for (const saved of ['{"volume":"loud","muted":1}', '{"volume":400}', '{"volume":-1}', '{"volume":null}']) {
    expect(new ViewSettings(memory({ 'freewheel.view': saved })).current).toMatchObject(LOUD);
  }
});

it('keeps the buttons on screen during a ride only for those who chose so', () => {
  const store = memory();
  const view = new ViewSettings(store);
  expect(view.current.keepButtons).toBeUndefined();
  view.choose({ keepButtons: true });
  expect(new ViewSettings(store).current.keepButtons).toBe(true);
  expect(new ViewSettings(memory({ 'freewheel.view': '{"keepButtons":1}' })).current.keepButtons).toBeUndefined();
});

it('remembers how high and far away the camera is, within what it can do', () => {
  const store = memory();
  const view = new ViewSettings(store);
  expect(view.current.framing).toBeUndefined();
  view.choose({ framing: { lift: 0.5, distance: 9 } });
  view.choose({ steady: true });
  expect(new ViewSettings(store).current).toMatchObject({ framing: { lift: 0.5, distance: 9 }, steady: true });
  view.choose({ framing: undefined });
  expect(new ViewSettings(store).current.framing).toBeUndefined();
  for (const framing of ['7', 'null', '{"lift":0.5}', '{"lift":3,"distance":9}', '{"lift":0.5,"distance":"9"}']) {
    const saved = memory({ 'freewheel.view': `{"framing":${framing}}` });
    expect(new ViewSettings(saved).current.framing).toBeUndefined();
  }
});
