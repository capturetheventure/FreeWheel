import '@fontsource/barlow-semi-condensed/latin-500.css';
import '@fontsource/barlow-semi-condensed/latin-600.css';
import '@fontsource/barlow-semi-condensed/latin-ext-500.css';
import '@fontsource/barlow-semi-condensed/latin-ext-600.css';
import { render } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { CLICK_S, type Side } from '../camera/orbit';
import type { TelemetrySource } from '../net/source';
import type { LoadingState } from '../render/loading';
import type { KitName } from '../rider/kit';
import { forgetSteering, isMarked, isSteering } from './focus';
import { bindingFor, type KeyBinding } from './keymap';
import { AppModel } from './model';
import { arrowsTurnCamera, perform, steeringTurnsCamera } from './perform';
import { ClosedScreen } from './screens/ClosedScreen';
import { DevicesPanel } from './screens/DevicesPanel';
import { GhostsPanel } from './screens/GhostsPanel';
import { KeysPanel } from './screens/KeysPanel';
import { LoadingContext, LoadingNote } from './screens/LoadingNote';
import { RideScreen } from './screens/RideScreen';
import { RidersPanel } from './screens/RidersPanel';
import { RidesPanel } from './screens/RidesPanel';
import { RouteTestContext, RouteTestScreen, type RouteTesting } from './screens/RouteTestScreen';
import { RoutesPanel } from './screens/RoutesPanel';
import { SettingsPanel } from './screens/SettingsPanel';
import { StartScreen } from './screens/StartScreen';
import { StopDialog } from './screens/StopDialog';
import { saveFile } from './saveFile';
import { SummaryScreen } from './screens/SummaryScreen';
import { LeaveWorkoutDialog } from './screens/LeaveWorkoutDialog';
import { WorkoutsPanel } from './screens/WorkoutsPanel';
import { browserStorage, onSettingsChanged } from './settings';
import './ui.css';
import { ModelContext, useActions, useModel } from './useModel';
import { useView, ViewContext } from './useView';
import type { ViewSettings } from './view';

/** Puts the screens over the page. They follow `source` from then on. */
export function mountUi(
  parent: HTMLElement,
  source: TelemetrySource,
  view: ViewSettings,
  loading: LoadingState,
  testing: RouteTesting,
  kit?: KitName,
): AppModel {
  const model = new AppModel(source, browserStorage(), undefined, saveFile, view, kit);
  onSettingsChanged(() => model.adoptSettings());
  const root = document.createElement('div');
  root.className = 'ui';
  parent.append(root);
  render(
    <ModelContext.Provider value={model}>
      <ViewContext.Provider value={view}>
        <LoadingContext.Provider value={loading}>
          <RouteTestContext.Provider value={testing}>
            <App />
          </RouteTestContext.Provider>
        </LoadingContext.Provider>
      </ViewContext.Provider>
    </ModelContext.Provider>,
    root,
  );
  return model;
}

function App() {
  const session = useModel((s) => s.session);
  const summary = useModel((s) => s.summary);
  const panel = useModel((s) => s.panel);
  const testing = useModel((s) => s.testing);
  const closed = useModel((s) => s.closed);
  const connection = useModel((s) => s.connection.state);
  useShortcuts();
  const { test, camera } = useContext(RouteTestContext);
  // A panel has its own use for the arrow keys.
  useEffect(() => camera.release(), [panel, testing]);
  // Without a connection nobody hears that the remote lets go.
  useEffect(() => {
    for (const each of [camera, test.camera]) each.release();
  }, [connection]);
  useSteeringKept(panel !== null);
  const startScreen = useFocusKept(testing);
  if (closed) return <ClosedScreen />;
  return (
    <>
      {session !== 'not_started' ? (
        <RideScreen />
      ) : summary ? (
        <SummaryScreen summary={summary} />
      ) : (
        <>
          {testing && <RouteTestScreen />}
          {/* Stays as it is behind the test, with all that was typed. */}
          <div ref={startScreen} hidden={testing}>
            <StartScreen />
          </div>
        </>
      )}
      {session === 'not_started' && !testing && <LoadingNote />}
      {panel === 'devices' && <DevicesPanel />}
      {panel === 'stop' && <StopDialog />}
      {panel === 'rides' && <RidesPanel />}
      {panel === 'routes' && <RoutesPanel />}
      {panel === 'workouts' && <WorkoutsPanel />}
      {panel === 'ghosts' && <GhostsPanel />}
      {panel === 'leave' && <LeaveWorkoutDialog />}
      {panel === 'settings' && <SettingsPanel />}
      {panel === 'keys' && <KeysPanel />}
      {panel === 'riders' && <RidersPanel />}
      <p class="spoken" role="status">
        {session === 'paused' ? 'Ride paused' : session === 'riding' ? 'Riding' : testing ? 'Route test' : ''}
      </p>
    </>
  );
}

/** Moving the mark in a panel says nothing about the screen behind it: there, the arrows do what they did. */
function useSteeringKept(open: boolean): void {
  const before = useRef(false);
  useLayoutEffect(() => {
    if (open) before.current = isSteering();
    else if (!before.current) forgetSteering();
  }, [open]);
}

/** What is hidden loses the focus. Gives it back to the same button afterwards. */
function useFocusKept(hidden: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const kept = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (hidden) {
      const inside = focused instanceof HTMLElement && root.current?.contains(focused);
      kept.current = inside ? focused : null;
      kept.current?.blur();
    } else kept.current?.focus({ preventScroll: true });
  }, [hidden]);
  return root;
}

/** Holding a key repeats it faster than anyone can follow. */
const REPEAT_MS = 110;

/** Remotes send these two as keys, through BikeControl. Nobody is at a keyboard then. */
const isRemoteLike = (binding: KeyBinding | undefined): boolean =>
  binding?.action === 'harder' || binding?.action === 'easier';

const isTyping = ({ target }: Event): boolean =>
  target instanceof Element && target.closest('input') !== null;

function useShortcuts(): void {
  const model = useActions();
  const view = useView();
  const { test, camera } = useContext(RouteTestContext);
  useEffect(() => {
    let last = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      // macOS never reports letting go of a key while Command is down.
      if (event.key === 'Meta') camera.release();
      if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      const binding = bindingFor(event.key);
      if (!isRemoteLike(binding) && !isTyping(event)) document.documentElement.dataset.keys = '';
      if (!binding) return;
      // A dialog closes itself on Escape and has its own buttons for the rest.
      if (model.state.panel !== null && !binding.always) return;
      const target = event.target instanceof Element ? event.target : null;
      if (isTyping(event)) return;
      // On a focused button these two press that button.
      if (target?.closest('button') && (event.key === ' ' || event.key === 'Enter')) return;

      event.preventDefault();
      const { action } = binding;
      if ((action === 'left' || action === 'right') && arrowsTurnCamera(model.state, isSteering(), isMarked())) {
        return camera.hold(action, true);
      }
      if (event.repeat && (!binding.repeats || event.timeStamp - last < REPEAT_MS)) return;
      last = event.timeStamp;
      if (action === 'mute') return view.choose({ muted: !view.current.muted });
      if (action === 'camera') return (model.state.testing ? test.camera : camera).reset();
      perform(model, action);
    };
    // Whatever else is going on: a key that is let go must never stay held.
    const onKeyUp = ({ key }: KeyboardEvent) => {
      const action = bindingFor(key)?.action;
      if (action === 'left' || action === 'right') camera.hold(action, false);
    };
    const release = () => camera.release();
    const steer = (side: Side, pressed: boolean) => {
      if (!pressed) for (const each of [camera, test.camera]) each.hold(side, false);
      else if (!steeringTurnsCamera(model.state, isMarked())) perform(model, side);
      else (model.state.testing ? test.camera : camera).hold(side, true, CLICK_S);
    };
    const stopListening = model.onButton((button, pressed) => {
      // Of several windows, only one that can be seen should press its buttons.
      if (pressed && document.visibilityState !== 'visible') return;
      if (button === 'steer_left' || button === 'steer_right') steer(button === 'steer_left' ? 'left' : 'right', pressed);
      else perform(model, button);
    });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    document.addEventListener('pointerdown', forgetSteering);
    return () => {
      stopListening();
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
      document.removeEventListener('pointerdown', forgetSteering);
    };
  }, [model, view, test, camera]);
}
