import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useReducer } from 'preact/hooks';
import type { Orbit } from '../../camera/orbit';
import type { Outlook } from '../../camera/outlook';
import type { Control, Jump, RouteTest } from '../../ride/routeTest';
import { emptySample } from '../../route/route';
import type { TierName } from '../../world/look/quality';
import { Button } from '../components/controls';
import { Icon } from '../components/icons';
import { formatDistance, formatGradient, formatSpeed, formatWhole, NO_VALUE } from '../format';
import { testKeyDown, testKeyUp } from '../testKeys';
import { useActions, useModel } from '../useModel';
import { QUALITY_CHOICES } from '../view';
import { LoadingNote } from './LoadingNote';

export interface RouteTesting {
  test: RouteTest;
  /** The camera of the ride; the test has its own. */
  camera: Orbit;
  /** What the screens leave free of the 3D view. */
  outlook: Outlook;
  /** How much is drawn right now. */
  tier: () => TierName;
}

export const RouteTestContext = createContext<RouteTesting>(null as unknown as RouteTesting);

/** Numbers changing faster than this can't be read. */
const REFRESH_MS = 200;

/** Looking at the route without riding it. Everything here is this browser's own. */
export function RouteTestScreen() {
  const model = useActions();
  const { test } = useContext(RouteTestContext);
  const name = useModel((s) => s.route?.name ?? '');
  const [, refresh] = useReducer<number, void>((n) => n + 1, 0);
  useEffect(() => {
    const timer = setInterval(() => refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  useHeldKeys(test);
  const act = (what: () => void) => () => {
    what();
    refresh();
  };
  const jump = (to: Jump) => act(() => test.jump(to));
  return (
    <main class="ride route-test" aria-label="Route test">
      <header class="ride-top">
        <div class="plate test-name">
          <h1>Route test</h1>
          <p>{name}</p>
          <p class="note">Not a ride: nothing is recorded, and your trainer is left alone.</p>
        </div>
        <div class="actions">
          <Button onPress={() => model.openSettings('picture')} shortcut="V">
            <Icon name="settings" />
            Settings
          </Button>
          <Button onPress={() => model.leaveTest()} shortcut="Esc">
            <Icon name="close" />
            Leave test
          </Button>
        </div>
        <LoadingNote />
      </header>
      <div class="test-bottom">
        <Figures />
        <section class="plate test-controls" aria-label="Move along the route">
          <div class="test-row">
            <Button onPress={jump('start')} shortcut="Home">
              Start
            </Button>
            <Button onPress={jump('behind')} shortcut="PgDn">
              −1 km
            </Button>
            <Button onPress={jump('ahead')} shortcut="PgUp">
              +1 km
            </Button>
            <Button onPress={jump('end')} shortcut="End">
              End
            </Button>
          </div>
          <div class="test-row">
            <Hold control="left">Look left</Hold>
            <Button
              disabled={test.camera.isDefault}
              onPress={act(() => test.lookAhead())}
              shortcut="Space"
            >
              Ahead
            </Button>
            <Hold control="right">Look right</Hold>
          </div>
          <div class="test-row test-drive">
            <Hold control="back">Back</Hold>
            <Button
              class={test.isHeld('slow') ? 'is-on' : ''}
              aria-pressed={test.isHeld('slow')}
              onPress={act(() => test.hold('slow', !test.isHeld('slow')))}
              shortcut="Shift"
            >
              Slow
            </Button>
            <Hold control="forward">Forward</Hold>
          </div>
        </section>
      </div>
    </main>
  );
}

const ARROWS = { forward: '↑', back: '↓', left: '←', right: '→', slow: '' } as const;

/** Works as long as it is pressed. A key or a remote can't hold it: they turn it on and off. */
function Hold({ control, children }: { control: Control; children: ComponentChildren }) {
  const { test } = useContext(RouteTestContext);
  const [, refresh] = useReducer<number, void>((n) => n + 1, 0);
  const set = (on: boolean) => {
    if (test.isHeld(control) === on) return;
    test.hold(control, on);
    refresh();
  };
  const release = () => set(false);
  return (
    <button
      type="button"
      class={`button hold ${test.isHeld(control) ? 'is-on' : ''}`}
      aria-pressed={test.isHeld(control)}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Goes on when the finger slides off the button.
        event.currentTarget.setPointerCapture(event.pointerId);
        set(true);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.detail === 0) set(!test.isHeld(control));
        else event.currentTarget.blur(); // the keyboard goes back to the arrow keys
      }}
    >
      {children}
      <kbd>{ARROWS[control]}</kbd>
    </button>
  );
}

const here = emptySample();

function Figures() {
  const { test, tier } = useContext(RouteTestContext);
  const { road, frames } = test;
  const at = road && road.wrap(test.position);
  if (road && at !== null) road.sample(at, here);
  const drawn = QUALITY_CHOICES.find(({ value }) => value === tier())?.name.toLowerCase();
  return (
    <section class="plate test-figures" aria-label="Figures">
      <dl>
        <Figure name="Along the route" unit={`of ${formatDistance(road && road.length)} km`}>
          {formatDistance(at)}
        </Figure>
        <Figure name="Speed" unit="km/h">
          {road ? formatSpeed(test.speed).replace('-', '−') : NO_VALUE}
        </Figure>
        <Figure name="Altitude" unit="m">
          {formatWhole(road && here.elevation)}
        </Figure>
        <Figure name="Gradient" unit="%">
          {formatGradient(road && here.gradient * 100)}
        </Figure>
      </dl>
      <p class="test-frames">
        {frames.fps === 0 ? (
          'Measuring frames'
        ) : (
          <>
            <strong>{frames.fps.toFixed(0)} fps</strong> {frames.typical.toFixed(1)} ms, slowest{' '}
            {frames.slowest.toFixed(0)} ms, {drawn} graphics
          </>
        )}
      </p>
    </section>
  );
}

function Figure({
  name,
  unit,
  children,
}: {
  name: string;
  unit: string;
  children: ComponentChildren;
}) {
  return (
    <div class="figure">
      <dt>{name}</dt>
      <dd>
        {children} <span class="unit">{unit}</span>
      </dd>
    </div>
  );
}

function useHeldKeys(test: RouteTest): void {
  const model = useActions();
  const panel = useModel((s) => s.panel);
  // A panel has its own use for the arrow keys.
  useEffect(() => test.release(), [panel]);
  useEffect(() => {
    // Before the shortcuts of the other screens, which leave alone what is dealt with here.
    const down = (event: KeyboardEvent) => {
      if (model.state.panel !== null) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input')) return;
      if (event.key === ' ' && target?.closest('button')) return; // presses it
      if (testKeyDown(test, event)) event.preventDefault();
    };
    const up = (event: KeyboardEvent) => testKeyUp(test, event);
    const release = () => test.release();
    document.addEventListener('keydown', down, true);
    document.addEventListener('keyup', up, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', release);
    return () => {
      release();
      document.removeEventListener('keydown', down, true);
      document.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', release);
    };
  }, [model, test]);
}
