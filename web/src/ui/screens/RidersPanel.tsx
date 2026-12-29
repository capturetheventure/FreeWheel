import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RiderProfile } from '../../net/protocol';
import { KITS } from '../../rider/kit';
import { Button, Dialog, NumberField } from '../components/controls';
import { KitPicker, KitPicture } from '../components/KitChoice';
import { formatPlain } from '../format';
import { isBlank, MAX_NAME, riderOf } from '../riders';
import { DEFAULTS, LIMITS, type Rider } from '../settings';
import { useActions, useModel } from '../useModel';
import { FtpField } from './WorkoutsPanel';

/** Who is riding, and what is kept about them. */
export function RidersPanel() {
  const model = useActions();
  const riders = useModel((s) => s.riders);
  const online = useModel((s) => s.connection.state === 'connected');
  const problem = useModel((s) => s.notices.riders);
  const [editing, setEditing] = useState<RiderProfile | 'new' | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const close = () => model.open(null);
  // Not in a layout effect: the dialog opens in one, and moves the focus.
  useEffect(() => {
    if (editing !== null) return;
    const all = body.current!;
    (all.querySelector<HTMLElement>('[aria-current=true]') ?? all.querySelector('button'))?.focus();
  }, [editing, riders?.profiles.length]);
  if (!riders) return <LocalRider />;
  const { profiles, activeId, leftover } = riders;
  return (
    <Dialog class="sheet" title="Riders" onClose={editing === null ? close : () => setEditing(null)}>
      <header class="sheet-head">
        <h1>{editing === null ? 'Who is riding?' : editing === 'new' ? 'New rider' : editing.name}</h1>
        {editing === null && (
          <Button onPress={close} shortcut="Esc">
            Done
          </Button>
        )}
      </header>
      <div class="sheet-body" ref={body}>
        {!online && (
          <p class="message message-bad">
            The bridge isn't connected. You can change riders once it is back.
          </p>
        )}
        {problem && (
          <p class="message message-bad" role="alert">
            {problem}
          </p>
        )}
        {editing === null ? (
          <>
            <ul class="routes">
              {profiles.map((profile) => (
                <Entry
                  key={profile.id}
                  profile={profile}
                  current={profile.id === activeId}
                  only={profiles.length === 1}
                  onEdit={() => setEditing(profile)}
                />
              ))}
            </ul>
            <Button disabled={!online} onPress={() => setEditing('new')}>
              Add a rider
            </Button>
          </>
        ) : (
          <RiderForm
            key={editing === 'new' ? 'new' : editing.id}
            name={editing === 'new' ? '' : editing.name}
            rider={editing === 'new' ? (leftover ?? DEFAULTS.rider) : riderOf(editing)}
            taken={profiles.filter((p) => p !== editing && p.id !== idOf(editing)).map((p) => p.name)}
            action={editing === 'new' ? 'Add rider' : 'Save'}
            onCancel={() => setEditing(null)}
            onSubmit={(name, rider) => {
              if (editing === 'new') return model.addRider(name, rider);
              model.editRider(editing.id, name, rider);
              setEditing(null);
            }}
          />
        )}
      </div>
    </Dialog>
  );
}

/** With a bridge that keeps no riders: the one of this browser. */
function LocalRider() {
  const model = useActions();
  const rider = useModel((s) => s.rider);
  const close = () => model.open(null);
  return (
    <Dialog class="sheet" title="Rider" onClose={close}>
      <header class="sheet-head">
        <h1>Rider</h1>
        <Button onPress={close} shortcut="Esc">
          Done
        </Button>
      </header>
      <div class="sheet-body">
        <div class="fields">
          <NumberField
            name="Weight"
            unit="kg"
            step={0.5}
            {...LIMITS.riderKg}
            value={rider.riderKg}
            onChange={(riderKg) => model.setRider({ riderKg })}
          />
          <NumberField
            name="Bike"
            unit="kg"
            step={0.5}
            {...LIMITS.bikeKg}
            value={rider.bikeKg}
            onChange={(bikeKg) => model.setRider({ bikeKg })}
          />
          <FtpField />
          <KitPicker kit={rider.kit} onChoose={(kit) => model.setRider({ kit })} />
        </div>
      </div>
    </Dialog>
  );
}

const idOf = (editing: RiderProfile | 'new'): string | null =>
  editing === 'new' ? null : editing.id;

function Entry({
  profile,
  current,
  only,
  onEdit,
}: {
  profile: RiderProfile;
  current: boolean;
  only: boolean;
  onEdit: () => void;
}) {
  const model = useActions();
  const online = useModel((s) => s.connection.state === 'connected');
  const [removing, setRemoving] = useState(false);
  const { id, name } = profile;
  return (
    <li>
      <button
        type="button"
        class="route rider-card"
        aria-current={current}
        disabled={!online}
        onClick={() => model.chooseRider(id)}
        onKeyDown={(event) => {
          if (event.repeat) event.preventDefault();
        }}
      >
        <KitPicture kit={KITS[riderOf(profile).kit].kit} />
        <span class="route-name">{name}</span>
        <RiderFigures rider={riderOf(profile)} />
      </button>
      {removing ? (
        <div class="route-remove rider-remove" role="group" aria-label={`Delete ${name}`}>
          <p>Delete {name} and these settings? The rides stay under “Everybody”.</p>
          <Button key="no" autoFocus onPress={() => setRemoving(false)}>
            Keep
          </Button>
          <Button
            key="yes"
            kind="danger"
            disabled={!online}
            onPress={() => {
              setRemoving(false);
              model.removeRider(id);
            }}
          >
            Delete
          </Button>
        </div>
      ) : (
        <div class="route-remove">
          <Button kind="quiet" aria-label={`Edit ${name}`} disabled={!online} onPress={onEdit}>
            Edit
          </Button>
          {!only && (
            <Button kind="quiet" aria-label={`Delete ${name}`} onPress={() => setRemoving(true)}>
              Delete…
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function RiderFigures({ rider: { riderKg, bikeKg, ftpW } }: { rider: Rider }) {
  return (
    <span class="rider-figures">
      <span>{formatPlain(riderKg)} kg,</span> <span>bike {formatPlain(bikeKg)} kg,</span>{' '}
      <span>FTP {ftpW} W</span>
    </span>
  );
}

function RiderForm({
  name: before,
  rider: initial,
  taken,
  action,
  onCancel,
  onSubmit,
}: {
  name: string;
  rider: Rider;
  taken: string[];
  action: string;
  onCancel: () => void;
  onSubmit: (name: string, rider: Rider) => void;
}) {
  const online = useModel((s) => s.connection.state === 'connected');
  const adding = useModel((s) => s.addingRider);
  const [name, setName] = useState(before);
  const [rider, setRider] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const trimmed = name.trim();
  const isTaken = taken.some((other) => other.toLowerCase() === trimmed.toLowerCase());
  useLayoutEffect(() => {
    // The browser then refuses to submit the form and says why.
    input.current?.setCustomValidity(
      isBlank(trimmed) ? 'A rider needs a name' : isTaken ? `There already is a rider called ${trimmed}` : '',
    );
  }, [trimmed, isTaken]);
  useEffect(() => input.current?.focus(), []);
  const change = (part: Partial<Rider>) => setRider((now) => ({ ...now, ...part }));
  return (
    <form
      class="rider-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(trimmed, rider);
      }}
    >
      <div class="fields">
        <label class="field field-wide">
          <span class="field-name">Name</span>
          <input
            ref={input}
            class="text-input"
            value={name}
            maxLength={MAX_NAME}
            autocomplete="off"
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <NumberField
          name="Weight"
          unit="kg"
          step={0.5}
          {...LIMITS.riderKg}
          value={rider.riderKg}
          onChange={(riderKg) => change({ riderKg })}
        />
        <NumberField
          name="Bike"
          unit="kg"
          step={0.5}
          {...LIMITS.bikeKg}
          value={rider.bikeKg}
          onChange={(bikeKg) => change({ bikeKg })}
        />
        <NumberField
          name="FTP"
          unit="W"
          step={5}
          {...LIMITS.ftpW}
          value={rider.ftpW}
          onChange={(watts) => change({ ftpW: Math.round(watts) })}
        />
        <NumberField
          name="Height"
          unit="cm"
          step={1}
          {...LIMITS.heightCm}
          value={rider.heightCm}
          onChange={(cm) => change({ heightCm: Math.round(cm) })}
        />
        <p class="note field-wide">
          FTP is the power held for about an hour; workouts are shares of it, and the time
          a route takes is reckoned at 70 % of it. The height changes
          only the figure on the road.
        </p>
        <KitPicker kit={rider.kit} onChoose={(kit) => change({ kit })} />
      </div>
      <div class="rider-form-actions">
        <Button kind="primary" type="submit" disabled={!online || adding}>
          {adding ? 'Adding…' : action}
        </Button>
        <Button onPress={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
