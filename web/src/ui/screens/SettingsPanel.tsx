import type { ComponentChildren } from 'preact';
import { useContext, useLayoutEffect, useRef } from 'preact/hooks';
import { Button, Dialog, Stepper } from '../components/controls';
import { sectionsOf, type SettingsSection } from '../model';
import { LIMITS } from '../settings';
import { useActions, useModel } from '../useModel';
import { useView } from '../useView';
import { LOOK_CHOICES, QUALITY_CHOICES, stillness } from '../view';
import { AllowedBridges } from './BridgeQuestion';
import { useLoading } from './LoadingNote';
import { RouteTestContext } from './RouteTestScreen';

const ON_OFF = [{ value: 'on', name: 'On' }, { value: 'off', name: 'Off' }] as const;
const BUTTON_CHOICES = [{ value: 'fade', name: 'Fade out' }, { value: 'keep', name: 'Stay' }] as const;
const VOLUME_STEP = 10;
const DIFFICULTY_STEP_PCT = 10;

const SECTIONS: Record<SettingsSection, { name: string; Content: () => ComponentChildren }> = {
  now: { name: 'Now', Content: Now },
  riding: { name: 'Riding', Content: Riding },
  picture: { name: 'Picture and sound', Content: Picture },
  camera: { name: 'Camera', Content: Camera },
};

/** Low on the screen and without a veil, so that the road shows what a choice does. */
export function SettingsPanel() {
  const model = useActions();
  const sections = useModel((s) => sectionsOf(s).join()).split(',') as SettingsSection[];
  const wanted = useModel((s) => s.settings);
  const section = sections.includes(wanted) ? wanted : sections[0]!;
  const loading = useLoading();
  const tabs = useRef<HTMLDivElement>(null);
  // After the dialog has opened, which marks its first button: that closes it again.
  useLayoutEffect(() => {
    tabs.current!.querySelector<HTMLElement>('.is-on')?.focus({ preventScroll: true });
  }, []);
  const close = () => model.open(null);
  const { Content } = SECTIONS[section];
  return (
    <Dialog class="settings" title="Settings" onClose={close}>
      <header class="sheet-head">
        <h1>Settings</h1>
        <Button onPress={close} shortcut="Esc">
          Close
        </Button>
      </header>
      <div class="switch sections" role="group" aria-label="Sections" ref={tabs}>
        {sections.map((value) => (
          <Button
            key={value}
            class={value === section ? 'is-on' : ''}
            aria-pressed={value === section}
            onPress={() => model.openSettings(value)}
          >
            {SECTIONS[value].name}
          </Button>
        ))}
      </div>
      <div class="settings-body" key={section}>
        <Content />
        {/* The note over the road can't be heard while this dialog is open. */}
        <p class={loading?.state === 'failed' ? 'message message-bad' : 'spoken'} role="status">
          {loading?.text}
        </p>
      </div>
    </Dialog>
  );
}

/** What is changed in the middle of a ride, without looking for it. */
function Now() {
  return (
    <>
      <Difficulty />
      <TimeOfDay />
      <SoundAndVolume />
    </>
  );
}

function Riding() {
  const model = useActions();
  const view = useView();
  const name = useModel((s) => s.riderName);
  const several = useModel((s) => (s.riders?.profiles.length ?? 0) > 1);
  const nobody = useModel((s) => s.riders !== null && s.riderName === null);
  const autoPause = useModel((s) => s.rider.autoPause);
  return (
    <>
      {name === null ? (
        <p class="note">
          {nobody
            ? 'Auto-pause and trainer difficulty belong to a rider. Say who is riding first.'
            : 'This bridge is older than this page and has no settings for riding. Restart it with the current version.'}
        </p>
      ) : (
        <>
          {several && <p class="note">For {name}. Every rider has their own.</p>}
          <Choice
            name="Auto-pause"
            choices={ON_OFF}
            value={autoPause ? 'on' : 'off'}
            onChoose={(next) => model.setRider({ autoPause: next === 'on' })}
            note="Pauses the ride when you haven't pedalled for ten seconds, and goes on when you start again. Rolling down a hill doesn't count as stopping."
          />
          <Difficulty explained />
        </>
      )}
      <Choice
        name="Buttons while riding"
        choices={BUTTON_CHOICES}
        value={view.current.keepButtons ? 'keep' : 'fade'}
        onChoose={(next) => view.choose({ keepButtons: next === 'keep' })}
        note="Once faded, they come back with the mouse, a touch or a key. For everyone on this screen."
      />
      <AllowedBridges />
    </>
  );
}

/** Nothing for a bridge that has no such setting. */
function Difficulty({ explained = false }: { explained?: boolean }) {
  const model = useActions();
  const difficulty = useModel((s) => (s.riderName === null ? null : s.rider.difficultyPct));
  if (difficulty === null) return null;
  const { min, max } = LIMITS.difficultyPct;
  return (
    <Setting
      name="Trainer difficulty"
      note={
        <>
          {difficulty === 100
            ? 'You feel every hill as steep as it is.'
            : `A 10 % climb feels like ${difficulty / 10} %.`}
          {explained &&
            " Only the trainer changes. Your speed still follows from your power and the real hill. Has no effect in ERG, on a workout's targets or in a free ride."}
        </>
      }
    >
      <Stepper
        name="Trainer difficulty"
        onStep={(direction) => {
          const next = difficulty + direction * DIFFICULTY_STEP_PCT;
          model.setRider({ difficultyPct: Math.min(Math.max(next, min), max) });
        }}
      >
        {difficulty} <span class="unit">%</span>
      </Stepper>
    </Setting>
  );
}

function Picture() {
  const view = useView();
  return (
    <>
      <TimeOfDay />
      <Choice
        name="Graphics"
        choices={QUALITY_CHOICES}
        value={view.current.quality}
        onChoose={(quality) => view.choose({ quality })}
        note="Automatic starts high and uses less detail if this computer can't keep up."
      />
      <SoundAndVolume />
    </>
  );
}

function TimeOfDay() {
  const view = useView();
  const loading = useLoading();
  return (
    <Choice
      name="Time of day"
      choices={LOOK_CHOICES}
      value={view.current.look}
      busy={loading?.state === 'working'}
      onChoose={(look) => view.choose({ look })}
      note="By route: the light of the route's picture."
    />
  );
}

function SoundAndVolume() {
  const view = useView();
  const { volume, muted } = view.current;
  return (
    <div class="setting-pair">
      <Choice
        name="Sound"
        choices={ON_OFF}
        value={muted ? 'off' : 'on'}
        onChoose={(next) => view.choose({ muted: next === 'off' })}
      />
      <Setting name="Volume">
        <Stepper
          name="Volume"
          onStep={(direction) => {
            const next = Math.min(Math.max(volume + direction * VOLUME_STEP, 0), 100);
            view.choose({ volume: next, muted: false });
          }}
        >
          {volume}
          <span class="unit">%</span>
        </Stepper>
      </Setting>
    </div>
  );
}

function Camera() {
  const model = useActions();
  const view = useView();
  const { test, camera } = useContext(RouteTestContext);
  return (
    <>
      <Setting
        name="Position"
        note="Drag the road to turn, raise or lower the camera, scroll or pinch to go closer. Height and distance are remembered."
      >
        <Button onPress={() => (model.state.testing ? test.camera : camera).reset()} shortcut="C">
          Back behind the rider
        </Button>
      </Setting>
      <Choice
        name="Gentle movement"
        choices={ON_OFF}
        value={stillness(view.current.steady) ? 'off' : 'on'}
        onChoose={(next) => view.choose({ steady: next === 'off' })}
        note="The camera drifts a little, as if somebody held it."
      />
    </>
  );
}

function Setting({
  name,
  note,
  children,
}: {
  name: string;
  note?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <section class="setting" aria-label={name}>
      <h2>{name}</h2>
      {children}
      {note && <p class="note">{note}</p>}
    </section>
  );
}

function Choice<T extends string>({
  name,
  choices,
  value,
  busy = false,
  onChoose,
  note,
}: {
  name: string;
  choices: readonly { value: T; name: string }[];
  value: string;
  /** The one in force has been accepted, but can't be seen yet. */
  busy?: boolean;
  onChoose: (value: T) => void;
  note?: string;
}) {
  return (
    <Setting name={name} note={note}>
      <div class="switch" role="group" aria-label={name}>
        {choices.map((choice) => (
          <Button
            key={choice.value}
            class={choice.value === value ? `is-on ${busy ? 'is-busy' : ''}` : ''}
            aria-pressed={choice.value === value}
            onPress={() => onChoose(choice.value)}
          >
            {choice.name}
          </Button>
        ))}
      </div>
    </Setting>
  );
}
