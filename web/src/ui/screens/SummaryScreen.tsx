import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SessionSummary } from '../../net/protocol';
import { Button } from '../components/controls';
import { formatDistance, formatDuration, formatStart, formatWhole, NO_VALUE } from '../format';
import { useActions, useModel } from '../useModel';
import { QuitButton } from './ClosedScreen';
import { DownloadButton, DownloadProblem } from './Download';
import { EffortsOutcome } from './EffortsOutcome';
import { Pictures } from './Pictures';
import { useOutlook } from './StartScreen';
import { WorkoutOutcome } from './WorkoutOutcome';

export function SummaryScreen({ summary }: { summary: SessionSummary }) {
  const model = useActions();
  const ride = useModel((s) => s.ride);
  const fromList = useModel((s) => s.fromList);
  const averageSpeed =
    summary.duration_s > 0 ? (summary.distance_m / summary.duration_s) * 3.6 : 0;
  const figures: [name: string, value: string, unit: string][] = [
    ['Highest power', formatWhole(summary.max_power_w), 'W'],
    ['Average heart rate', formatWhole(summary.avg_hr_bpm), 'bpm'],
    ['Average cadence', formatWhole(summary.avg_cadence_rpm), 'rpm'],
    ['Average speed', averageSpeed.toFixed(1), 'km/h'],
    ['Work', formatWhole(summary.energy_kj), 'kJ'],
  ];
  const title =
    summary.label ??
    (fromList ? (summary.workout?.name ?? ride?.route_name ?? 'Ride') : 'Ride finished');
  const about = [
    summary.label === null || summary.label === ride?.route_name || fromList ? null : ride?.route_name,
    summary.rider_name,
    fromList && ride ? formatStart(ride.started_at) : null,
  ].filter(Boolean);
  const foot = useRef<HTMLDivElement>(null);
  useOutlook(foot);
  return (
    <main class="after" aria-label="Summary">
      <section class="after-first">
        <FinishPicture />
        <header class="top">
          <p class="brand plate">
            <span class="wordmark">FreeWheel</span>
          </p>
          <nav class="corner">
            <QuitButton />
          </nav>
        </header>
        <div class="start-foot" ref={foot}>
          {summary.save_error !== null && <NotSaved reason={summary.save_error} />}
          <div class="after-row">
            <section class="plate after-main" aria-label="The ride">
              <div class="after-title">
                <div>
                  <h1>{title}</h1>
                  {about.length > 0 && <p class="lead">{about.join(', ')}</p>}
                </div>
                <NameOfRide />
              </div>
              <dl class="after-figures">
                <Main name="Distance" unit="km">
                  {formatDistance(summary.distance_m)}
                </Main>
                <Main name="Riding time">{formatDuration(summary.duration_s)}</Main>
                <Main name="Average power" unit="W">
                  {formatWhole(summary.avg_power_w)}
                </Main>
                <Main name="Climbed" unit="m">
                  {formatWhole(summary.elevation_gain_m)}
                </Main>
              </dl>
            </section>
            <div class="go">
              <Button
                kind="primary"
                class="button-big"
                autoFocus
                shortcut="Enter"
                onPress={() => model.dismissSummary()}
              >
                {fromList ? 'Back to past rides' : 'Set up another ride'}
              </Button>
            </div>
          </div>
        </div>
      </section>
      <div class="after-rest">
        <EffortsOutcome efforts={summary.efforts} />
        {summary.workout && <WorkoutOutcome result={summary.workout} profileId={summary.profile_id} />}
        <section class="outcome" aria-label="More figures">
          <h2>More figures</h2>
          <dl class="all-figures">
            {figures
              .filter(([, value]) => value !== NO_VALUE)
              .map(([name, value, unit]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    {value} <span class="unit">{unit}</span>
                  </dd>
                </div>
              ))}
          </dl>
        </section>
        {ride && <Pictures ride={ride} />}
        {summary.save_error === null && <Outcome path={summary.file_path} rideId={summary.ride_id} />}
      </div>
    </main>
  );
}

/** Until it is there, or without one, the world is still where the ride ended. */
function FinishPicture() {
  const picture = useModel((s) => s.pictures.finish);
  return picture ? (
    <div class="finish-picture">
      <img src={picture} alt="You at the finish" />
    </div>
  ) : null;
}

function Main({ name, unit, children }: { name: string; unit?: string; children: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>
        {children} {unit && <span class="unit">{unit}</span>}
      </dd>
    </div>
  );
}

/** Afterwards, when there is something to say about it. */
function NameOfRide() {
  const model = useActions();
  const ride = useModel((s) => s.ride);
  const problem = useModel((s) => s.notices.name);
  const [naming, setNaming] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Before the next key, which would be a shortcut. Not every browser focuses what it selects.
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [naming]);
  // A ride from before there were riders is found by its name, which is the rider's.
  if (!ride || (ride.profile_id === null && ride.label !== null)) return null;
  if (!naming) {
    return (
      <div class="naming">
        <Button kind="quiet" onPress={() => setNaming(true)}>
          {ride.label === null ? 'Give it a name' : 'Rename'}
        </Button>
        {problem && (
          <p class="message message-bad" role="alert">
            {problem}
          </p>
        )}
      </div>
    );
  }
  return (
    <form
      class="naming"
      onSubmit={(event) => {
        event.preventDefault();
        model.nameRide(input.current!.value);
        setNaming(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setNaming(false);
      }}
    >
      <input
        ref={input}
        class="text-input"
        aria-label="Name of the ride"
        placeholder={ride.route_name ?? undefined}
        defaultValue={ride.label ?? ''}
        maxLength={60}
        autocomplete="off"
      />
      <Button type="submit">Save name</Button>
    </form>
  );
}

function NotSaved({ reason }: { reason: string }) {
  return (
    <section class="outcome message message-bad">
      <h2>Not saved yet</h2>
      <p>{reason}</p>
    </section>
  );
}

function Outcome({ path, rideId }: { path: string | null; rideId: string | null }) {
  return path === null ? (
    <section class="outcome">
      <h2>Discarded</h2>
      <p>No file was kept.</p>
    </section>
  ) : (
    <section class="outcome saved">
      <h2>Saved on the bridge's computer</h2>
      <p class="path">{path}</p>
      {rideId !== null && <DownloadButton rideId={rideId} />}
      {rideId !== null && <DownloadProblem rideId={rideId} />}
    </section>
  );
}
