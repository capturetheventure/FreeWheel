import type { ComponentChildren } from 'preact';
import { useContext, useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { coveredBelow } from '../../camera/outlook';
import type { RouteLoaded } from '../../net/protocol';
import { KITS } from '../../rider/kit';
import { Button, Tile } from '../components/controls';
import { ElevationProfile } from '../components/ElevationProfile';
import { KitPicture } from '../components/KitChoice';
import { WorkoutProfile } from '../components/WorkoutProfile';
import { describeSlots, glance, holdsPower, nothingChosen } from '../devices';
import { formatDistance, formatWhole } from '../format';
import { chosenGhost, ghostFigures, ghostName, ghostsFor } from '../ghost';
import { createProfile } from '../profile';
import { steadyWatts, timeFor } from '../routes';
import { useActions, useModel } from '../useModel';
import { effortOf, formatLength, pictureOfWorkout } from '../workouts';
import { QuitButton } from './ClosedScreen';
import { Unreachable } from './Connection';
import { RiderFigures } from './RidersPanel';
import { RouteTestContext } from './RouteTestScreen';

/** The world with the chosen route in it, and what is still to be chosen along its edges. */
export function StartScreen() {
  const { kind } = useActions();
  const connected = useModel((s) => s.connection.state === 'connected');
  return (
    <main class="start" aria-label="Start a ride">
      <header class="top">
        <p class="brand plate">
          <span class="wordmark">FreeWheel</span>
          {kind === 'mock' && <span class="note">Simulated rider</span>}
        </p>
        {connected && <Corner />}
      </header>
      {connected ? <Setup /> : <NoBridge />}
    </main>
  );
}

function NoBridge() {
  const box = useRef<HTMLDivElement>(null);
  useOutlook(box);
  return (
    <div ref={box} class="no-bridge">
      <Unreachable />
    </div>
  );
}

/** What isn't about the next ride. */
function Corner() {
  const model = useActions();
  const name = useModel((s) => s.riderName);
  const kit = useModel((s) => s.rider.kit);
  const several = useModel((s) => s.riders !== null && s.riderName === null);
  return (
    <nav class="corner" aria-label="Rider, rides and settings">
      <Button class="who" onPress={() => model.open('riders')} shortcut="U">
        <KitPicture kit={KITS[kit].kit} />
        <span class="who-name">{name ?? (several ? 'Who is riding?' : 'Rider')}</span>
      </Button>
      <Button onPress={() => model.open('rides')}>Past rides</Button>
      <Button onPress={() => model.openSettings('riding')} shortcut="O">
        Settings
      </Button>
      <QuitButton />
    </nav>
  );
}

function Setup() {
  const model = useActions();
  const route = useModel((s) => s.route);
  const fresh = useModel((s) => nothingChosen(s.sensors));
  const foot = useRef<HTMLFormElement>(null);
  useOutlook(foot);
  return (
    <form
      ref={foot}
      class="start-foot"
      onSubmit={(event) => {
        event.preventDefault();
        if (fresh) model.open('devices');
        else model.startRide();
      }}
    >
      <Messages />
      {route ? <Course route={route} /> : <FreeRide />}
      <div class="start-row">
        <WorkoutTile />
        <GhostTile />
        <DevicesTile />
        <div class="go">
          <Button kind="primary" type="submit" class="button-big" autoFocus shortcut="Enter">
            {fresh ? 'Find your devices' : 'Start ride'}
          </Button>
          {fresh && <Button onPress={() => model.startRide()}>Start without devices</Button>}
        </div>
      </div>
    </form>
  );
}

/** Tells the 3D view what is left of the window, so that the rider isn't behind the buttons. */
export function useOutlook(foot: { current: HTMLElement | null }): void {
  const { outlook } = useContext(RouteTestContext);
  useLayoutEffect(() => {
    const measure = () => {
      const boxes = [...foot.current!.children].map((part) => part.getBoundingClientRect());
      // Hidden behind the route test, they cover nothing.
      const seen = boxes.filter(({ height }) => height > 0);
      outlook.covered = coveredBelow(seen, innerWidth, innerHeight);
    };
    const observer = new ResizeObserver(measure);
    for (const part of [foot.current!, ...foot.current!.children]) observer.observe(part);
    addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      removeEventListener('resize', measure);
      outlook.covered = 0;
    };
  }, [outlook]);
}

function Messages() {
  const model = useActions();
  const missedEnd = useModel((s) => s.missedEnd);
  const noBluetooth = useModel((s) => s.app?.problem ?? null);
  const riders = useModel((s) => s.riders);
  const riderProblem = useModel((s) => s.notices.riders);
  const problem = useModel((s) => s.notices.start);
  const active = riders?.profiles.find(({ id }) => id === riders.activeId);
  const leftover = riders?.leftover;
  return (
    <div class="messages">
      {missedEnd && (
        <p class="message">
          Your last ride ended while this window was disconnected. It isn't among your saved rides, so
          it was discarded or could not be saved.
        </p>
      )}
      {active && leftover && (
        <div class="message leftover">
          <p>
            This browser still has settings from before there were riders:{' '}
            <RiderFigures rider={leftover} />, kit {KITS[leftover.kit].name}. For someone else, add a
            rider: the form starts with them.
          </p>
          <Button onPress={() => model.settleLeftover(true)}>Use for {active.name}</Button>
          <Button kind="quiet" onPress={() => model.settleLeftover(false)}>
            Forget them
          </Button>
        </div>
      )}
      {riderProblem && <p class="message message-bad">{riderProblem}</p>}
      {noBluetooth && <p class="message message-bad">{noBluetooth}</p>}
      {problem && (
        <p class="message message-bad" role="alert">
          The ride did not start. {problem}
        </p>
      )}
    </div>
  );
}

function Course({ route }: { route: RouteLoaded }) {
  const profile = useMemo(() => createProfile(route), [route]);
  const position = useModel((s) => s.telemetry?.route_position_m ?? null);
  const rider = useModel((s) => s.rider);
  // An older bridge has no FTP to go by.
  const known = useModel((s) => s.workouts !== null);
  const time = useMemo(() => (known ? timeFor(route, rider) : null), [route, rider, known]);
  return (
    <CoursePlate name={route.name}>
      <dl class="facts">
        <Fact name={route.is_loop ? 'One lap' : 'Distance'} unit="km">
          {formatDistance(route.total_distance_m)}
        </Fact>
        <Fact name="Climbing" unit="m">
          {formatWhole(profile.climbM)}
        </Fact>
        <Fact name="Steepest" unit="%">
          {profile.steepestPct.toFixed(1)}
        </Fact>
        {time && <Fact name={`At a steady ${formatWhole(steadyWatts(rider.ftpW))} W`}>{`about ${time}`}</Fact>}
      </dl>
      <ElevationProfile profile={profile} position={position} />
    </CoursePlate>
  );
}

function FreeRide() {
  return (
    <CoursePlate name="Free ride">
      <p class="lead">You set the gradient yourself while riding. The road is only scenery.</p>
    </CoursePlate>
  );
}

/** Pressed anywhere, it opens the routes. The button in it is for keys, remotes and screen readers. */
function CoursePlate({ name, children }: { name: string; children: ComponentChildren }) {
  const model = useActions();
  const choice = useModel((s) => s.routes !== null);
  const change = () => model.open('routes');
  return (
    <section
      class={`plate course ${choice ? 'is-choice' : ''}`}
      aria-label="Route"
      onClick={choice ? change : undefined}
    >
      <div class="course-head">
        <h1>{name}</h1>
        {choice && (
          <Button kind="quiet" aria-label="Change route" shortcut="R" onPress={change}>
            Change
          </Button>
        )}
      </div>
      {children}
    </section>
  );
}

function Fact({ name, unit, children }: { name: string; unit?: string; children: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {children} {unit && <span class="unit">{unit}</span>}
      </dd>
    </div>
  );
}

function WorkoutTile() {
  const model = useActions();
  const workouts = useModel((s) => s.workouts);
  const chosen = useModel((s) => s.workout?.workout_id ?? null);
  const held = useModel((s) => holdsPower(s.trainer));
  const ftpW = useModel((s) => s.rider.ftpW);
  if (!workouts) return null;
  const workout = workouts.find(({ id }) => id === chosen);
  const effort = workout && effortOf(workout);
  let detail: ComponentChildren = 'Just ride';
  if (workout) {
    detail = !held
      ? `${formatLength(workout.duration_s)}, you hold the targets yourself`
      : `${formatLength(workout.duration_s)}${effort ? `, ${Math.round(effort.average * ftpW)} W on average` : ''}`;
  }
  return (
    <Tile
      name="Workout"
      shortcut="P"
      detail={detail}
      picture={workout && <WorkoutProfile picture={pictureOfWorkout(workout)} />}
      onPress={() => model.open('workouts')}
    >
      {workout?.name ?? 'None'}
    </Tile>
  );
}

/** Nothing while there is no earlier ride to choose. */
function GhostTile() {
  const model = useActions();
  const ghosts = useModel((s) => s.ghosts);
  const route = useModel((s) => s.route);
  const profileId = useModel((s) => s.riders?.activeId);
  const choice = useModel((s) => s.rider.ghost);
  const rides = ghostsFor(ghosts, route, profileId);
  if (!route || rides.length === 0) return null;
  const ghost = chosenGhost(choice, rides);
  return (
    <Tile
      name="Ghost"
      shortcut="G"
      detail={ghost ? ghostFigures(ghost, route.is_loop) : 'You ride alone'}
      onPress={() => model.open('ghosts')}
    >
      {!ghost ? 'None' : ghost.best ? 'Your best ride' : ghostName(ghost)}
    </Tile>
  );
}

function DevicesTile() {
  const model = useActions();
  const sensors = useModel((s) => s.sensors);
  const telemetry = useModel((s) => s.telemetry);
  const trainer = useModel((s) => s.trainer);
  const { title, detail, tone } = glance(sensors, describeSlots(sensors, telemetry, trainer));
  return (
    <Tile name="Devices" shortcut="D" detail={detail} tone={tone} onPress={() => model.open('devices')}>
      {title}
    </Tile>
  );
}
