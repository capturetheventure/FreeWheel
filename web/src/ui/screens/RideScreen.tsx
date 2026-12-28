import { useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'preact/hooks';
import type { DiscoveredDevice } from '../../net/protocol';
import { Button, Stepper } from '../components/controls';
import { Icon } from '../components/icons';
import { feelsRoad, holdsPower, isLimited } from '../devices';
import { forgetSteering, isMarked, unmark } from '../focus';
import { formatGradient } from '../format';
import { bindingFor } from '../keymap';
import { ERG_STEP_W, GRADIENT_STEP_PCT } from '../model';
import { Losses, needsRider, rest } from '../rest';
import { useActions, useModel } from '../useModel';
import { ViewContext } from '../useView';
import { LostDuringRide } from './Connection';
import { Dashboard } from './Dashboard';
import { WorkoutPlate } from './WorkoutPlate';
import { LoadingContext, LoadingNote } from './LoadingNote';

const NOTICE_MS = 12_000;

export function RideScreen() {
  const connected = useModel((s) => s.connection.state === 'connected');
  const paused = useModel((s) => s.session === 'paused');
  const inWorkout = useModel((s) => s.workout?.state === 'running');
  const [lost, rideOnWithout] = useLosses();
  useRest(lost.length > 0);
  return (
    <main class="ride" data-paused={paused} data-connected={connected} aria-label="Ride">
      <header class="ride-top">
        {connected ? (
          <section class="resistance" aria-label="Resistance">
            <WorkoutPlate />
            <Refusal />
            {lost.map((device) => (
              <Lost key={device.id} device={device} onAccept={() => rideOnWithout(device)} />
            ))}
            <TrainerTrouble lost={lost} />
            {inWorkout ? <WorkoutControls /> : <Resistance />}
          </section>
        ) : (
          <span />
        )}
        <Actions connected={connected} paused={paused} />
        <LoadingNote />
      </header>
      {!connected ? <LostDuringRide /> : paused && <Paused />}
      <Dashboard />
    </main>
  );
}

const TICK_MS = 250;

/** Lets the buttons fade while nobody needs them, and brings them back with any sign of life. */
function useRest(lost: boolean): void {
  const model = useActions();
  const view = useContext(ViewContext);
  const loading = useContext(LoadingContext);
  const missing = useRef(lost);
  missing.current = lost;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const stopListening = rest.onChange((resting) => {
      // First, or its outline would fade as well. Safari leaves some of that behind.
      if (resting && isMarked()) unmark();
      root.toggleAttribute('data-resting', resting);
    });
    forgetSteering(); // what was marked before the ride is no longer there
    rest.begin();
    let pressed = false;
    /** A tap that brings the buttons back mustn't press the one that appears under it. */
    let swallow = false;
    const wake = () => rest.wake();
    const down = () => {
      pressed = true;
      swallow = rest.resting;
      wake();
    };
    const up = () => {
      pressed = false;
      wake();
    };
    const click = (event: MouseEvent) => {
      if (!swallow || event.detail === 0) return;
      swallow = false;
      event.preventDefault();
      event.stopPropagation();
      unmark();
    };
    const key = ({ key: name }: KeyboardEvent) => {
      const action = bindingFor(name)?.action;
      const shifts = action === 'harder' || action === 'easier';
      const adjusts = (action === 'up' || action === 'down') && !isMarked();
      if (!shifts && !adjusts) wake();
    };
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || loading.first) return;
      const marked = isMarked();
      const held = pressed || view.current.keepButtons === true || needsRider(model.state);
      rest.update(TICK_MS, { held: held || missing.current || loading.shown?.state === 'failed', marked });
    }, TICK_MS);
    const listeners = [
      ...[['pointermove', wake], ['wheel', wake], ['pointerdown', down], ['pointerup', up]],
      ...[['pointercancel', up], ['keydown', key], ['click', click]],
    ] as [string, (event: Event) => void][];
    const options = { capture: true, passive: false };
    for (const [type, listener] of listeners) document.addEventListener(type, listener, options);
    return () => {
      clearInterval(timer);
      for (const [type, listener] of listeners) document.removeEventListener(type, listener, options);
      rest.wake();
      stopListening();
    };
  }, [model, view, loading]);
}

function useLosses(): [DiscoveredDevice[], (device: DiscoveredDevice) => void] {
  const losses = useMemo(() => new Losses(), []);
  const [, refresh] = useReducer<number, void>((n) => n + 1, 0);
  const lost = losses.of(useModel((s) => s.sensors));
  return [
    lost,
    (device) => {
      losses.accept(device);
      refresh();
    },
  ];
}

function Lost({ device, onAccept }: { device: DiscoveredDevice; onAccept: () => void }) {
  const model = useActions();
  const erg = useModel((s) => (s.resistance.mode === 'erg' ? s.resistance.watts : null));
  const isTrainer = device.active_roles.includes('trainer');
  return (
    <div class="resistance-note" role="alert">
      <p>
        <strong>{device.name}</strong>{' '}
        {device.state === 'failed' ? 'is gone.' : 'is gone. Reconnecting.'}
        {isTrainer && erg !== null && ` It holds ${erg} W again once it is back.`}
      </p>
      <Button onPress={() => model.open('devices')}>Devices</Button>
      <Button kind="quiet" onPress={onAccept}>
        Ride on
      </Button>
    </div>
  );
}

/** A trainer that is there but doesn't do what it is asked. */
function TrainerTrouble({ lost }: { lost: DiscoveredDevice[] }) {
  const trainer = useModel((s) => s.trainer);
  const { mode, watts } = useModel((s) => s.resistance);
  const refused = useModel((s) => s.notices.resistance !== undefined);
  const inWorkout = useModel((s) => s.workout?.state === 'running');
  if (!trainer) return null;
  let text: string | null = null;
  const gone = lost.some((device) => device.active_roles.includes('trainer'));
  if (trainer.control === 'blocked') text = trainer.problem;
  else if (inWorkout) text = null;
  else if (mode === 'erg' && !holdsPower(trainer)) {
    text = gone || refused ? null : `The trainer is gone. It holds ${watts} W again once it is back.`;
  } else if (isLimited(trainer)) {
    text = `${trainer.erg_watts} W is more or less than your trainer can hold. It holds ${trainer.erg_applied_watts} W.`;
  }
  return text === null ? null : (
    <div class="resistance-note" role="status">
      <p>{text}</p>
    </div>
  );
}

function Actions({ connected, paused }: { connected: boolean; paused: boolean }) {
  const model = useActions();
  return (
    <div class="actions">
      <Button onPress={() => model.open('devices')} shortcut="D">
        <Icon name="devices" />
        Devices
      </Button>
      <Button onPress={() => model.openSettings('now')} shortcut="V">
        <Icon name="settings" />
        Settings
      </Button>
      {connected && !paused && (
        <>
          <Button onPress={() => model.open('stop')} shortcut="S">
            <Icon name="stop" />
            Finish
          </Button>
          {/* Where a remote starts: what is wanted most, and does the least harm. */}
          <Button class="is-first" onPress={() => model.togglePause()} shortcut="Space">
            <Icon name="pause" />
            Pause
          </Button>
        </>
      )}
    </div>
  );
}

function Paused() {
  const model = useActions();
  const auto = useModel((s) => s.autoPaused);
  return (
    <section class="paused" aria-label="Paused">
      <div>
        <h1>Paused</h1>
        <p>
          {auto
            ? 'You stopped pedalling. Pedal, and you go on from this spot.'
            : "Not recording. You'll go on from this spot."}
        </p>
      </div>
      <div class="paused-actions">
        <Button
          class="button-big"
          autoFocus
          onPress={() => model.togglePause()}
          shortcut="Space"
        >
          <Icon name="play" />
          Resume
        </Button>
        {auto && (
          <Button class="button-big" onPress={() => model.stayPaused()}>
            <Icon name="pause" />
            Stay paused
          </Button>
        )}
        <Button class="button-big" onPress={() => model.open('stop')} shortcut="S">
          <Icon name="stop" />
          Finish
        </Button>
      </div>
    </section>
  );
}

function Resistance() {
  const model = useActions();
  const { mode, watts } = useModel((s) => s.resistance);
  const freeRide = useModel((s) => s.route === null);
  const gradient = useModel((s) => s.telemetry?.gradient_pct ?? null);
  const trainer = useModel((s) => s.trainer); // `canHoldPower` depends on it
  const canErg = model.canHoldPower;
  const erg = mode === 'erg';

  return (
    <>
      <div class="resistance-row">
        <div class="switch" role="group" aria-label="What sets the resistance">
          <Button onPress={() => model.followCourse()} class={erg ? '' : 'is-on'}>
            {freeRide ? 'Gradient' : 'Course'}
          </Button>
          <Button
            onPress={() => model.holdPower()}
            class={erg ? 'is-on' : canErg ? '' : 'is-unavailable'}
            shortcut="E"
          >
            ERG
          </Button>
        </div>
        {erg ? (
          <Stepper
            name="Target power"
            onStep={(direction) => model.changeTarget(direction * ERG_STEP_W)}
          >
            {watts} <span class="unit">W</span>
          </Stepper>
        ) : (
          <>
            {trainer && feelsRoad(trainer) && (
              <Stepper name="Gear" onStep={(direction) => model.shift(direction)}>
                <span class="unit">Gear</span> {trainer.gear}
              </Stepper>
            )}
            <Hills />
            {freeRide && (
              <Stepper
                name="Gradient"
                onStep={(direction) => model.changeGradient(direction * GRADIENT_STEP_PCT)}
              >
                {formatGradient(gradient)} <span class="unit">%</span>
              </Stepper>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** How much of the hills is felt. Leads to where that is set. */
function Hills() {
  const model = useActions();
  const difficulty = useModel((s) => (s.riderName === null ? null : s.rider.difficultyPct));
  const felt = useModel((s) => s.route !== null && feelsRoad(s.trainer));
  if (difficulty === null || !felt) return null;
  return (
    <Button
      class={difficulty < 100 ? 'hills is-eased' : 'hills'}
      aria-label={`Trainer difficulty ${difficulty} %`}
      onPress={() => model.openSettings('riding')}
    >
      <span>
        <span class="unit">Hills</span> {difficulty} <span class="unit">%</span>
      </span>
    </Button>
  );
}

/** In place of the above: the workout decides, and the rider how hard it is as a whole. */
function WorkoutControls() {
  const model = useActions();
  const intensity = useModel((s) => s.workout?.intensity_pct ?? 100);
  const free = useModel((s) => s.workout?.target_w == null);
  const gear = useModel((s) => (s.trainer && feelsRoad(s.trainer) ? s.trainer.gear : null));
  return (
    <div class="resistance-row">
      {!free ? (
        <Stepper name="Intensity of the workout" onStep={(direction) => model.shift(direction)}>
          {intensity} <span class="unit">%</span>
        </Stepper>
      ) : (
        gear !== null && (
          <Stepper name="Gear" onStep={(direction) => model.shift(direction)}>
            <span class="unit">Gear</span> {gear}
          </Stepper>
        )
      )}
      {free && <Hills />}
      <Button onPress={() => model.skipSegment()} shortcut="N">
        <span>
          Skip<span class="wordy"> part</span>
        </span>
      </Button>
      <Button onPress={() => model.open('leave')} shortcut="X">
        <span>
          Leave<span class="wordy"> workout</span>
        </span>
      </Button>
    </div>
  );
}

function Refusal() {
  const model = useActions();
  const notice = useModel((s) => s.notices.resistance);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => model.dismissNotice('resistance'), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <div class="resistance-note" role="alert">
      <p>{notice}</p>
      <Button onPress={() => model.open('devices')}>Devices</Button>
    </div>
  );
}
