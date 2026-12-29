import { isMarked, moveFocus, pressMarked, unmark } from './focus';
import type { Action } from './keymap';
import type { AppModel, AppState } from './model';
import { rest } from './rest';

/** Whether the screen is one of buttons to choose from, as opposed to a road to look at. */
const choosing = ({ state }: { state: Pick<AppState, 'panel' | 'session' | 'connection'> }): boolean =>
  state.panel !== null || state.session !== 'riding' || state.connection.state !== 'connected';

/**
 * Whether the keys for left and right turn the camera now, instead of moving
 * between buttons. While riding they do unless a button is marked. Where there are
 * buttons to choose from, they do until up or down has moved the mark (`steering`).
 * That a screen marks its main button by itself doesn't count. Only for the keyboard:
 * for a remote see `steeringTurnsCamera`.
 */
export const arrowsTurnCamera = (
  state: Pick<AppState, 'panel' | 'session' | 'connection'>,
  steering: boolean,
  marked: boolean,
): boolean => state.panel === null && !(choosing({ state }) ? steering : marked);

/**
 * The same for a remote's buttons for steering. Many remotes have no others for left and
 * right, so they move the mark wherever there are buttons to choose from.
 */
export const steeringTurnsCamera = (
  state: Pick<AppState, 'panel' | 'session' | 'connection' | 'testing'>,
  marked: boolean,
): boolean => state.panel === null && !marked && (state.testing || !choosing({ state }));

/** Not in place of a panel that is open: what was begun there would be lost. */
function toggleKeys(model: AppModel): void {
  if (model.state.panel === 'keys') model.open(null);
  else if (model.state.panel === null) model.open('keys');
}

/** Does what a key or a button on the remote stands for. */
export function perform(model: AppModel, action: Action): void {
  const { session, panel, summary, connection } = model.state;
  if (model.state.testing && panel === null) return performInTest(model, action);
  const inRide = session !== 'not_started' && connection.state === 'connected';
  switch (action) {
    case 'harder':
      return model.shift(1);
    case 'easier':
      return model.shift(-1);
    case 'pause':
      return model.togglePause();
    case 'finish':
      return inRide ? model.open('stop') : undefined;
    case 'erg':
      return inRide ? model.toggleErg() : undefined;
    case 'devices':
      return model.open('devices');
    case 'routes':
      return model.open('routes');
    case 'workouts':
      return model.open('workouts');
    case 'ghosts':
      return model.open('ghosts');
    case 'riders':
      return model.open('riders');
    case 'skip':
      return inRide ? model.skipSegment() : undefined;
    case 'leave':
      return inRide ? model.open('leave') : undefined;
    case 'test':
      return model.testRoute();
    case 'view':
      return model.openSettings(session === 'not_started' ? 'picture' : 'now');
    case 'options':
      return model.openSettings('riding');
    case 'keys':
      return toggleKeys(model);
    case 'up':
    case 'down':
      if (choosing(model) || isMarked()) moveFocus(action);
      else model.adjust(action === 'up' ? 1 : -1);
      return;
    case 'left':
    case 'right':
      if (!choosing(model)) rest.wake();
      return moveFocus(action);
    case 'select':
      if (choosing(model) || isMarked()) return pressMarked();
      // While riding nothing should happen by accident: this only shows the buttons.
      rest.wake();
      return moveFocus('up');
    case 'back':
      if (panel !== null) model.open(null);
      else if (session === 'paused') model.togglePause();
      else if (summary) model.dismissSummary();
      else unmark();
      return;
    case 'menu':
      // While riding, the menu is the pause screen.
      if (panel !== null) model.open(null);
      else if (session === 'not_started') model.open('devices');
      else model.togglePause();
      return;
  }
}

/**
 * While the route is being tested. The keys that move along it are held rather
 * than pressed and don't get here, see `testKeys.ts`; a remote's arrows do.
 */
function performInTest(model: AppModel, action: Action): void {
  switch (action) {
    case 'test':
    case 'back':
      return model.leaveTest();
    case 'keys':
      return toggleKeys(model);
    case 'view':
    case 'menu':
      return model.openSettings('picture');
    case 'up':
    case 'down':
    case 'left':
    case 'right':
      return moveFocus(action);
    case 'select':
      return pressMarked(false); // no button here is the main one
  }
}
