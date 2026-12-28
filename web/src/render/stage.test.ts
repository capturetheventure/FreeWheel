import { expect, it } from 'vitest';
import { Stage, type Scenery } from './stage';

interface Fake extends Scenery<string> {
  name: string;
  log: string[];
}

function setup() {
  const log: string[] = [];
  const inScene = new Set<string>();
  const alive = new Set<string>();
  const broken = new Set<string>();
  let hold: Promise<void> | null = null;
  const stage = new Stage<{ key: string }, string, Fake>(
    async ({ key }, look, signal) => {
      await hold;
      signal.throwIfAborted();
      if (broken.has(`build ${key}`)) throw new Error('no such land');
      alive.add(key);
      return {
        name: key,
        log,
        enter: async () => {
          if (broken.has(`enter ${key}`)) throw new Error('no such shader');
          inScene.add(key);
        },
        leave: () => void inScene.delete(key),
        setLook: async (next) => {
          if (broken.has(next)) throw new Error('no such light');
          log.push(`${key}: ${look} to ${next}`);
        },
        dispose: () => void alive.delete(key),
      };
    },
    ({ key }) => void log.push(`on stage: ${key}`),
  );
  const show = async (key: string, look = 'day') => {
    const wanted = stage.want({ key });
    if (wanted) await stage.bring(look);
    return wanted;
  };
  const state = () => ({ on: stage.current?.name, inScene: [...inScene], alive: [...alive] });
  return { stage, show, state, log, broken, wait: (until: Promise<void> | null) => void (hold = until) };
}

const only = (name: string) => ({ on: name, inScene: [name], alive: [name] });

it('replaces one world by the next and frees the first', async () => {
  const { show, state, log } = setup();
  await show('a');
  expect(state()).toEqual(only('a'));
  expect(await show('b')).toBe(true);
  expect(state()).toEqual(only('b'));
  expect(await show('b')).toBe(false);
  expect(log).toEqual(['on stage: a', 'on stage: b']);
});

it.each(['build b', 'enter b'])('keeps the old world if the new one fails (%s), and lets it try again', async (what) => {
  const { show, state, broken } = setup();
  await show('a');
  broken.add(what);
  await expect(show('b')).rejects.toThrow('no such');
  expect(state()).toEqual(only('a'));
  expect(await show('a')).toBe(false);
  broken.clear();
  expect(await show('b')).toBe(true);
  expect(state()).toEqual(only('b'));
});

it('gives up a world that is no longer wanted while it is being built', async () => {
  const { stage, show, state, wait, log } = setup();
  await show('a');
  let go = () => {};
  wait(new Promise<void>((resolve) => (go = resolve)));
  const first = show('b');
  expect(stage.want({ key: 'c' })).toBe(true);
  go();
  await first;
  expect(state()).toEqual(only('a'));
  await stage.bring('day');
  expect(state()).toEqual(only('c'));
  expect(log).toEqual(['on stage: a', 'on stage: c']);
});

it('changes the look of the world that is there, or builds the next one with it', async () => {
  const { stage, show, log } = setup();
  await stage.bring('golden'); // nothing there yet
  await show('a', 'golden');
  await stage.bring('morning');
  await stage.bring('morning');
  await show('b', 'day');
  await stage.bring('day');
  expect(log).toEqual(['on stage: a', 'a: golden to morning', 'on stage: b']);
});

it('says what is due, and lets a look that failed be asked for again', async () => {
  const { stage, show, log, broken } = setup();
  expect(stage.due('day')).toBeNull();
  stage.want({ key: 'a' });
  expect(stage.due('day')).toEqual({ world: { key: 'a' } });
  await stage.bring('day');
  expect([stage.due('day'), stage.due('morning')]).toEqual([null, 'look']);
  broken.add('morning');
  await expect(stage.bring('morning')).rejects.toThrow('no such light');
  broken.clear();
  await stage.bring('morning');
  expect(stage.due('morning')).toBeNull();
  await show('a');
  expect(log).toEqual(['on stage: a', 'a: day to morning']);
});
