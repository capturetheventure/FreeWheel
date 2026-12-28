import type { Ride } from '../../net/protocol';
import { Button, Dialog } from '../components/controls';
import { folderOf, formatDistance, formatDuration, formatStart, formatWhole } from '../format';
import { useActions, useModel } from '../useModel';
import { DownloadButton, DownloadProblem } from './Download';

export function RidesPanel() {
  const model = useActions();
  const rides = useModel((s) => s.rides);
  const online = useModel((s) => s.connection.state === 'connected');
  const problem = useModel((s) => s.notices.rides);
  const of = useModel((s) => s.riders?.profiles.find(({ id }) => id === s.ridesOf) ?? null);
  const close = () => model.open(null);
  return (
    <Dialog class="sheet" title="Past rides" onClose={close}>
      <header class="sheet-head">
        <h1>Past rides</h1>
        <Button onPress={close} shortcut="Esc">
          Done
        </Button>
      </header>
      <div class="sheet-body">
        {!online && (
          <p class="message message-bad">
            The bridge isn't connected, so this list may be out of date.
          </p>
        )}
        {problem && <p class="message message-bad">{problem}</p>}
        <Whose />
        {rides?.list.length === 0 && (
          <p class="lead">No rides yet. Every ride {of ? `${of.name} saves` : 'you save'} shows up here.</p>
        )}
        {rides && rides.list.length > 0 && (
          <>
            <p class="note">
              The files are on the bridge's computer, in{' '}
              <span class="path">{folderOf(rides.list[0]!.file_path)}</span>
            </p>
            <ul class="rides">
              {rides.list.map((ride) => (
                <Entry key={ride.id} ride={ride} />
              ))}
            </ul>
          </>
        )}
        {rides?.hasMore && <Button onPress={() => model.loadOlderRides()}>Show older rides</Button>}
      </div>
    </Dialog>
  );
}

/** Whose rides to show. */
function Whose() {
  const model = useActions();
  const profiles = useModel((s) => s.riders?.profiles ?? null);
  const ridesOf = useModel((s) => s.ridesOf);
  if (!profiles) return null;
  const choice = (id: string | null, name: string) => (
    <Button
      key={id}
      class={id === ridesOf ? 'is-on' : ''}
      aria-pressed={id === ridesOf}
      onPress={() => model.showRidesOf(id)}
    >
      {name}
    </Button>
  );
  return (
    <div class="whose" role="group" aria-label="Whose rides">
      {profiles.map(({ id, name }) => choice(id, name))}
      {choice(null, 'Everybody')}
    </div>
  );
}

function Entry({ ride }: { ride: Ride }) {
  const model = useActions();
  // Under the name they have now, if they are still there.
  const rider = useModel((s) =>
    s.riders?.profiles.find(({ id }) => id === ride.profile_id)?.name ?? ride.rider_name,
  );
  const everybody = useModel((s) => s.ridesOf === null);
  const title = ride.label ?? ride.workout?.name ?? ride.route_name;
  return (
    <li class="past-ride">
      <div>
        <h2>{title ?? 'Ride'}</h2>
        <p class="note">
          {everybody && rider !== null && `${rider}, `}
          {formatStart(ride.started_at)}
        </p>
      </div>
      <p class="past-figures">
        <Figure value={formatDistance(ride.distance_m)} unit="km" />
        <Figure value={formatDuration(ride.duration_s)} />
        <Figure value={formatWhole(ride.avg_power_w)} unit="W" />
      </p>
      <div class="past-actions">
        <Button onPress={() => model.viewRide(ride)}>Details</Button>
        <DownloadButton rideId={ride.id} />
      </div>
      <DownloadProblem rideId={ride.id} />
    </li>
  );
}

function Figure({ value, unit }: { value: string; unit?: string }) {
  return (
    <span>
      {value} {unit && <span class="unit">{unit}</span>}
    </span>
  );
}
