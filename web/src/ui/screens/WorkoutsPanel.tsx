import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { WorkoutInfo } from '../../net/protocol';
import { Button, Dialog, NumberField } from '../components/controls';
import { WorkoutProfile } from '../components/WorkoutProfile';
import { LIMITS } from '../settings';
import { useActions, useModel } from '../useModel';
import { effortOf, formatLength, pictureOfWorkout } from '../workouts';

export function WorkoutsPanel() {
  const model = useActions();
  const workouts = useModel((s) => s.workouts);
  const chosen = useModel((s) => s.workout?.workout_id ?? null);
  const online = useModel((s) => s.connection.state === 'connected');
  const problem = useModel((s) => s.notices.workouts);
  const added = useModel((s) => s.addedWorkout);
  const close = () => model.open(null);
  useEffect(() => {
    // The button that removed a workout is gone with it.
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>('.route[aria-current=true]')?.focus();
  }, [workouts]);
  if (!workouts) return null;
  const entries = (source: WorkoutInfo['source']) =>
    workouts
      .filter((workout) => workout.source === source)
      .map((workout) => (
        <Entry
          key={workout.id}
          workout={workout}
          current={workout.id === chosen}
          added={workout.id === added?.id}
        />
      ));
  const own = entries('own');
  return (
    <Dialog class="sheet" title="Workouts" onClose={close}>
      <header class="sheet-head">
        <h1>Workouts</h1>
        <Button onPress={close} shortcut="Esc">
          Done
        </Button>
      </header>
      <div class="sheet-body">
        {!online && (
          <p class="message message-bad">
            The bridge isn't connected. You can choose a workout once it is back.
          </p>
        )}
        <section class="workout-ftp-setting" aria-label="Your FTP">
          <FtpField />
          <p class="note">
            The power you could hold for about an hour. Every target is a share of it. If you don't
            know yours, start low or ride a ramp test.
          </p>
        </section>
        <ul class="routes">
          <li>
            <Card id={null} current={chosen === null}>
              <span class="route-name">No workout</span>
              <span class="route-about">Just ride.</span>
            </Card>
          </li>
          {entries('standard')}
        </ul>
        <section aria-label="Your own workouts">
          <h2>Your own workouts</h2>
          {own.length > 0 && <ul class="routes">{own}</ul>}
          {problem && (
            <p class="message message-bad" role="alert">
              {problem}
            </p>
          )}
          <p class={added?.alreadyThere ? 'message' : 'spoken'} role="status">
            {added?.alreadyThere ? 'You already had this workout.' : added ? 'Workout added' : ''}
          </p>
          <AddWorkout />
        </section>
      </div>
    </Dialog>
  );
}

/** The current rider's, with the workouts and, without profiles, under the rider. */
export function FtpField() {
  const model = useActions();
  const possible = useModel((s) => s.workouts !== null);
  const ftpW = useModel((s) => s.rider.ftpW);
  if (!possible) return null;
  return (
    <NumberField
      name="FTP"
      unit="W"
      step={5}
      {...LIMITS.ftpW}
      value={ftpW}
      onChange={(watts) => model.setRider({ ftpW: Math.round(watts) })}
    />
  );
}

function Picture({ workout }: { workout: WorkoutInfo }) {
  const picture = useMemo(() => pictureOfWorkout(workout), [workout]);
  return <WorkoutProfile picture={picture} />;
}

function Figures({ workout }: { workout: WorkoutInfo }) {
  const ftpW = useModel((s) => s.rider.ftpW);
  const effort = effortOf(workout);
  return (
    <span class="route-figures">
      <Figure>{formatLength(workout.duration_s)}</Figure>
      {effort && (
        <>
          <Figure unit="W on average">{Math.round(effort.average * ftpW)}</Figure>
          <Figure unit="W at most">{Math.round(effort.highest * ftpW)}</Figure>
        </>
      )}
    </span>
  );
}

function Figure({ unit, children }: { unit?: string; children: ComponentChildren }) {
  return (
    <span>
      {children} {unit && <span class="unit">{unit}</span>}
    </span>
  );
}

function AddWorkout() {
  const model = useActions();
  const online = useModel((s) => s.connection.state === 'connected');
  const adding = useModel((s) => s.addingWorkout);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <p class="note">FreeWheel reads .zwo files, which most apps for planning workouts can write.</p>
      <Button disabled={!online || adding} onPress={() => input.current?.click()}>
        {adding ? 'Adding…' : 'Add a .zwo file'}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".zwo"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void model.addWorkout(file);
          event.currentTarget.value = ''; // so that the same file can be tried again
        }}
      />
    </>
  );
}

function Entry({
  workout,
  current,
  added,
}: {
  workout: WorkoutInfo;
  current: boolean;
  added: boolean;
}) {
  const model = useActions();
  const [removing, setRemoving] = useState(false);
  const online = useModel((s) => s.connection.state === 'connected');
  return (
    <li>
      <Card id={workout.id} current={current} marked={added}>
        <span class="route-name">{workout.name}</span>
        {workout.description && <span class="route-about">{workout.description}</span>}
        <Picture workout={workout} />
        <Figures workout={workout} />
      </Card>
      {workout.source === 'own' &&
        (removing ? (
          <div class="route-remove" role="group" aria-label={`Remove ${workout.name}`}>
            <p>Remove this workout? Its file is deleted.</p>
            <Button key="no" autoFocus onPress={() => setRemoving(false)}>
              Keep it
            </Button>
            <Button
              key="yes"
              kind="danger"
              disabled={!online}
              onPress={() => {
                setRemoving(false);
                model.removeWorkout(workout.id);
              }}
            >
              Remove
            </Button>
          </div>
        ) : (
          <div class="route-remove">
            <Button
              kind="quiet"
              aria-label={`Remove ${workout.name}`}
              onPress={() => setRemoving(true)}
            >
              Remove…
            </Button>
          </div>
        ))}
    </li>
  );
}

/** As in the routes panel. The current one has the focus when the panel opens. */
function Card({
  id,
  current,
  marked = false,
  children,
}: {
  id: string | null;
  current: boolean;
  marked?: boolean;
  children: ComponentChildren;
}) {
  const model = useActions();
  const element = useRef<HTMLButtonElement>(null);
  const online = useModel((s) => s.connection.state === 'connected');
  const chosen = useModel((s) => s.choosingWorkout !== null && s.choosingWorkout.id === id);
  const waiting = useModel((s) => s.choosingWorkout !== null);
  const show = () => {
    element.current?.focus({ preventScroll: true });
    element.current?.scrollIntoView({ block: 'center' });
  };
  // Not in a layout effect: the dialog opens in one, and moves the focus.
  useEffect(() => {
    if (current) show();
  }, []);
  useEffect(() => {
    if (marked) show();
  }, [marked]);
  return (
    <button
      ref={element}
      type="button"
      class={`route ${chosen ? 'is-busy' : ''}`}
      aria-current={current}
      aria-busy={chosen}
      disabled={!online || (waiting && !chosen)}
      onClick={() => model.chooseWorkout(id)}
      onKeyDown={(event) => {
        if (event.repeat) event.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
