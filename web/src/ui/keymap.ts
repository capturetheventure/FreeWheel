import type { RemoteButton } from '../net/protocol';
import type { AppState } from './model';

/** Everything that can be done without a mouse, by key or by remote. */
export type Action =
  | Exclude<RemoteButton, 'steer_left' | 'steer_right'>
  | 'harder'
  | 'easier'
  | 'pause'
  | 'finish'
  | 'erg'
  | 'devices'
  | 'routes'
  | 'workouts'
  | 'ghosts'
  | 'riders'
  | 'skip'
  | 'leave'
  | 'test'
  | 'view'
  | 'camera'
  | 'options'
  | 'mute'
  | 'keys';

/** Where a key may do something different. */
export type Screen = 'start' | 'ride' | 'paused' | 'summary' | 'test';

export interface KeyBinding {
  action: Action;
  /** Values of `KeyboardEvent.key`, in lower case. Any of them will do. */
  keys: string[];
  /** For people. The first one is the one to give a remote. */
  label: string;
  does: string;
  /** What it does there, for the overview of that screen. Not on the others. */
  on: Partial<Record<Screen, string>>;
  /** Only in a workout, or only outside one. */
  workout?: boolean;
  /** Goes on while the key is held. */
  repeats?: boolean;
  /** Also while a panel or dialog is open. */
  always?: boolean;
}

/**
 * The one list of keys. `web/README.md` repeats it for people, and a test
 * compares the two.
 *
 * Letters are what is printed on the key, whatever the layout. None of these
 * moves between the QWERTY, QWERTZ and AZERTY layouts. `K` and `I` are what
 * MyWhoosh uses, so a remote set up for that shifts here too. The exception is
 * `M`, which is elsewhere on AZERTY: every player mutes with it, and no remote
 * has to send it.
 */
export const KEYS: readonly KeyBinding[] = [
  {
    action: 'harder',
    keys: ['k', '+', '='],
    label: '`K` or `+`',
    does: 'Shift up; in ERG, 5 W more; in a workout, all of it 2 % harder',
    on: { ride: 'Shift up; in ERG 5 W more, in a workout 2 % harder' },
    repeats: true,
    always: true,
  },
  {
    action: 'easier',
    keys: ['i', '-'],
    label: '`I` or `-`',
    does: 'Shift down; in ERG, 5 W less; in a workout, all of it 2 % easier',
    on: { ride: 'Shift down; in ERG 5 W less, in a workout 2 % easier' },
    repeats: true,
    always: true,
  },
  {
    action: 'pause',
    keys: [' '],
    label: '`Space`',
    does: 'Pause, resume',
    on: { ride: 'Pause', paused: 'Resume' },
  },
  {
    action: 'finish',
    keys: ['s'],
    label: '`S`',
    does: 'Finish: save, discard or keep riding',
    on: { ride: 'Finish', paused: 'Finish' },
  },
  {
    action: 'erg',
    keys: ['e'],
    label: '`E`',
    does: 'ERG on, off',
    on: { ride: 'ERG on, off' },
    workout: false,
  },
  {
    action: 'devices',
    keys: ['d'],
    label: '`D`',
    does: 'Devices',
    on: { start: 'Devices', ride: 'Devices', paused: 'Devices' },
  },
  {
    action: 'routes',
    keys: ['r'],
    label: '`R`',
    does: 'Before a ride: choose the route',
    on: { start: 'Choose the route' },
  },
  {
    action: 'workouts',
    keys: ['p'],
    label: '`P`',
    does: 'Before a ride: choose a workout',
    on: { start: 'Choose a workout' },
  },
  {
    action: 'ghosts',
    keys: ['g'],
    label: '`G`',
    does: 'Before a ride: choose the ghost, if there is an earlier ride on the route',
    on: { start: 'Choose the ghost, if there is an earlier ride' },
  },
  {
    action: 'riders',
    keys: ['u'],
    label: '`U`',
    does: 'Before a ride: choose who is riding',
    on: { start: 'Choose who is riding' },
  },
  {
    action: 'skip',
    keys: ['n'],
    label: '`N`',
    does: 'In a workout: on to the next part',
    on: { ride: 'On to the next part of the workout' },
    workout: true,
  },
  {
    action: 'leave',
    keys: ['x'],
    label: '`X`',
    does: 'In a workout: leave it and ride on',
    on: { ride: 'Leave the workout and ride on' },
    workout: true,
  },
  {
    action: 'test',
    keys: ['t'],
    label: '`T`',
    does: 'Before a ride: look around the route without riding; again: back to the start screen',
    on: { start: 'Look around on the route without riding', test: 'Back to the start screen' },
  },
  {
    action: 'view',
    keys: ['v'],
    label: '`V`',
    does: 'Settings: time of day, graphics, sound; during a ride what is changed most',
    on: {
      start: 'Settings: time of day, graphics, sound',
      ride: 'Settings: what is changed most during a ride',
      paused: 'Settings: what is changed most during a ride',
      test: 'Settings: time of day, graphics, sound',
    },
  },
  {
    action: 'camera',
    keys: ['c'],
    label: '`C`',
    does: 'Camera back behind the rider',
    on: {
      start: 'Camera back behind the rider',
      ride: 'Camera back behind the rider',
      paused: 'Camera back behind the rider',
      summary: 'Camera back behind the rider',
      test: 'Camera back behind the rider',
    },
  },
  {
    action: 'options',
    keys: ['o'],
    label: '`O`',
    does: 'Settings: auto-pause, trainer difficulty',
    on: {
      start: 'Settings: auto-pause, trainer difficulty',
      ride: 'Settings: auto-pause, trainer difficulty',
      paused: 'Settings: auto-pause, trainer difficulty',
    },
  },
  {
    action: 'mute',
    keys: ['m'],
    label: '`M`',
    does: 'Sound off, on',
    on: {
      start: 'Sound off, on',
      ride: 'Sound off, on',
      paused: 'Sound off, on',
      summary: 'Sound off, on',
      test: 'Sound off, on',
    },
    always: true,
  },
  {
    action: 'up',
    keys: ['arrowup'],
    label: '`↑`',
    does: 'Riding: harder, or in a free ride steeper. Otherwise: to the button above',
    on: {
      ride: 'Harder, or in a free ride steeper',
      start: 'To the button above',
      paused: 'To the button above',
      summary: 'To the button above',
    },
    repeats: true,
    always: true,
  },
  {
    action: 'down',
    keys: ['arrowdown'],
    label: '`↓`',
    does: 'Riding: easier, or in a free ride flatter. Otherwise: to the button below',
    on: {
      ride: 'Easier, or in a free ride flatter',
      start: 'To the button below',
      paused: 'To the button below',
      summary: 'To the button below',
    },
    repeats: true,
    always: true,
  },
  {
    action: 'left',
    keys: ['arrowleft'],
    label: '`←`',
    does: 'Hold: turn the camera to the left. In a panel, or once a button is marked: to the button on the left',
    on: {
      start: 'Hold: turn the camera to the left',
      ride: 'Hold: turn the camera to the left',
      paused: 'Hold: turn the camera to the left',
      summary: 'Hold: turn the camera to the left',
    },
    repeats: true,
    always: true,
  },
  {
    action: 'right',
    keys: ['arrowright'],
    label: '`→`',
    does: 'Hold: turn the camera to the right. In a panel, or once a button is marked: to the button on the right',
    on: {
      start: 'Hold: turn the camera to the right',
      ride: 'Hold: turn the camera to the right',
      paused: 'Hold: turn the camera to the right',
      summary: 'Hold: turn the camera to the right',
    },
    repeats: true,
    always: true,
  },
  {
    action: 'select',
    keys: ['enter'],
    label: '`Enter`',
    does: 'Press the marked button, or the main one if none is marked. Riding: show the buttons and mark Pause',
    on: {
      start: 'Press the marked button, or the yellow one',
      ride: 'Mark Pause; the arrows go on from there, and Enter presses',
      paused: 'Press the marked button',
      summary: 'Press the marked button, or the yellow one',
    },
    always: true,
  },
  {
    action: 'back',
    keys: ['escape'],
    label: '`Esc`',
    does: 'Close a panel; paused: resume; after a ride: set up the next; leave the route test; otherwise: unmark the button',
    on: {
      ride: 'Unmark the button',
      paused: 'Resume',
      summary: 'Set up the next ride',
      test: 'Back to the start screen',
    },
  },
  {
    action: 'keys',
    keys: ['?'],
    label: '`?`',
    does: 'Show the keys that work on this screen',
    on: {},
    always: true,
  },
];

export const screenOf = ({
  session,
  summary,
  testing,
}: Pick<AppState, 'session' | 'summary' | 'testing'>): Screen => {
  if (session !== 'not_started') return session === 'paused' ? 'paused' : 'ride';
  return testing ? 'test' : summary ? 'summary' : 'start';
};

/** The keys that do something on this screen, and what that is there. */
export const keysOn = (screen: Screen, inWorkout: boolean): { label: string; does: string }[] =>
  KEYS.flatMap(({ label, on, workout }) => {
    const does = on[screen];
    return does && (workout ?? inWorkout) === inWorkout ? [{ label, does }] : [];
  });

export const bindingFor = (key: string): KeyBinding | undefined =>
  KEYS.find(({ keys }) => keys.includes(key.toLowerCase()));

/** The rows of the table in the documentation. */
export const keyTable = (): string[] => KEYS.map(({ label, does }) => `| ${label} | ${does} |`);
