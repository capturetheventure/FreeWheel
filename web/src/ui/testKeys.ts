import type { Control, Jump, RouteTest } from '../ride/routeTest';

type Does = { hold: Control } | { jump: Jump } | { lookAhead: true };

interface TestKey {
  /** A value of `KeyboardEvent.key`, in lower case. */
  key: string;
  label: string;
  does: string;
  effect: Does;
}

/**
 * The keys of the route test, on top of those in `keymap.ts` and before them.
 * `web/README.md` repeats this list too.
 */
export const TEST_KEYS: readonly TestKey[] = [
  { key: 'arrowup', label: '`↑`', does: 'Hold: forward, up to 80 km/h', effect: { hold: 'forward' } },
  { key: 'arrowdown', label: '`↓`', does: 'Hold: backward', effect: { hold: 'back' } },
  { key: 'shift', label: '`Shift`', does: 'Hold as well: slowly, 15 km/h', effect: { hold: 'slow' } },
  { key: 'arrowleft', label: '`←`', does: 'Hold: turn the camera to the left', effect: { hold: 'left' } },
  { key: 'arrowright', label: '`→`', does: 'Hold: turn the camera to the right', effect: { hold: 'right' } },
  { key: ' ', label: '`Space`', does: 'Look ahead again', effect: { lookAhead: true } },
  { key: 'pageup', label: '`Page Up`', does: 'A kilometre on', effect: { jump: 'ahead' } },
  { key: 'pagedown', label: '`Page Down`', does: 'A kilometre back', effect: { jump: 'behind' } },
  { key: 'home', label: '`Home`', does: 'To the start', effect: { jump: 'start' } },
  {
    key: 'end',
    label: '`End`',
    does: 'To the end; on a loop, 100 m before the lap is full',
    effect: { jump: 'end' },
  },
];

export const testKeyTable = (): string[] =>
  TEST_KEYS.map(({ label, does }) => `| ${label} | ${does} |`);

export type KeyPress = Pick<
  KeyboardEvent,
  'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat'
>;

const find = (key: string) => TEST_KEYS.find((k) => k.key === key.toLowerCase());

/** True if the key was one of the route test's, and is thereby dealt with. */
export function testKeyDown(test: RouteTest, event: KeyPress): boolean {
  // macOS never reports letting go of a key while Command is down.
  if (event.key === 'Meta') test.release();
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const effect = find(event.key)?.effect;
  if (!effect) return false;
  if ('hold' in effect) {
    // It may have gone down while another window had the keyboard.
    if (event.shiftKey) test.hold('slow', true);
    test.hold(effect.hold, true);
  } else if (event.repeat) {
    // A held key would jump on before anything can be seen.
  } else if ('jump' in effect) test.jump(effect.jump);
  else test.lookAhead();
  return true;
}

/** Whatever else is pressed: a key that is let go must never stay held. */
export function testKeyUp(test: RouteTest, event: Pick<KeyPress, 'key'>): void {
  const effect = find(event.key)?.effect;
  if (effect && 'hold' in effect) test.hold(effect.hold, false);
}
