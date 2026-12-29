import type { ComponentChildren, VNode } from 'preact';
import { useMemo, useRef } from 'preact/hooks';
import type { RouteLoaded, TelemetryState, TrainerState } from '../../net/protocol';
import { createRoadAhead, type Cue, type View } from '../ahead';
import { ElevationProfile } from '../components/ElevationProfile';
import { Icon } from '../components/icons';
import { feelsRoad, holdsPower } from '../devices';
import {
  formatDistance,
  formatDuration,
  formatGradient,
  formatSpeed,
  formatStretch,
  formatWhole,
  NO_VALUE,
} from '../format';
import { createProfile } from '../profile';
import { ghostNote } from '../ghost';
import { useModel } from '../useModel';
import { EffortPlate } from './EffortPlate';

/**
 * The figures, in the two lower corners: the rider on the left, the road on the
 * right, and the picture between them down to the edge of the window.
 */
export function Dashboard() {
  return (
    <section class="dashboard" aria-label="Figures">
      <You />
      <div class="road-side">
        <div class="over-road">
          <EffortPlate />
          <GhostGap />
        </div>
        <Road />
      </div>
    </section>
  );
}

/** One line, and only while there is something to compare. */
function GhostGap() {
  const note = useModel((s) => ghostNote(s.ghost));
  return note === null ? null : <p class="plate ghost-gap">{note}</p>;
}

function Figure({
  name,
  unit,
  value,
  class: extra = '',
}: {
  name: string;
  unit: ComponentChildren;
  value: string | VNode;
  class?: string;
}) {
  return (
    <div class={`figure ${extra}`} data-none={value === NO_VALUE} data-length={typeof value === 'string' ? value.length : undefined}>
      <dt>
        <span class="name">{name}</span> <span class="unit">{unit}</span>
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

function You() {
  const telemetry = useModel((s) => s.telemetry);
  const trainer = useModel((s) => s.trainer);
  const erg = useModel((s) => s.resistance.mode === 'erg');
  const watts = useModel((s) => s.resistance.watts);
  const planned = useModel((s) => (s.workout?.state === 'running' ? s.workout.target_w : null));
  const strap = useModel(
    (s) => s.sensors?.devices.some((d) => d.active_roles.includes('heart_rate')) ?? false,
  );
  const difficulty = useModel((s) => (s.riderName === null ? 100 : s.rider.difficultyPct));
  const course = useModel((s) => s.route !== null);
  const intensity = useModel((s) => s.workout?.intensity_pct ?? 100);
  // Without a strap there is nothing to wait for: its place goes to the gear.
  const heart = strap || (telemetry !== null && telemetry.hr_bpm !== null);
  const holding = planned !== null || erg;
  const gears = !holding && trainer !== null && feelsRoad(trainer);
  const eased = gears && course && difficulty !== 100;
  return (
    <div class="plate you" data-heart={heart}>
      <dl class="effort">
        <Figure
          class="figure-main"
          name="Power"
          unit="W"
          value={formatWhole(telemetry && telemetry.power_w)}
        />
        {holding ? (
          <Target
            watts={planned ?? watts}
            name={planned === null ? 'ERG' : intensity === 100 ? 'Target' : `Target, ${intensity} %`}
            held={trainer === null ? planned === null : holdsPower(trainer) && (planned === null || trainer.mode === 'erg')}
          />
        ) : (
          (eased || (gears && heart)) && (
            <div class="gears">
              {heart && <Gear trainer={trainer} />}
              {eased && (
                <div class="hills-felt">
                  <dt>Hills</dt>
                  <dd>
                    {difficulty} <span class="unit">%</span>
                  </dd>
                </div>
              )}
            </div>
          )
        )}
      </dl>
      <dl class="figure-pair">
        <Figure
          name="Cadence"
          unit="rpm"
          value={formatWhole(telemetry && telemetry.cadence_rpm)}
        />
        {heart ? (
          <Figure
            name={telemetry?.hr_bpm === null ? 'Heart' : 'Heart rate'}
            unit={telemetry?.hr_bpm === null ? 'no signal' : 'bpm'}
            value={formatWhole(telemetry && telemetry.hr_bpm)}
          />
        ) : (
          gears && (
            <Figure name="Gear" unit={`of ${trainer.gear_count}`} value={<Shifted>{trainer.gear}</Shifted>} />
          )
        )}
      </dl>
    </div>
  );
}

/** Solid chalk, like the switch that turned it on: the trainer decides now, not the road. */
function Target({ watts, name, held }: { watts: number; name: string; held: boolean }) {
  return (
    <div class="target" data-held={held}>
      <dt>{held || name !== 'ERG' ? name : 'No trainer'}</dt>
      <dd>
        {watts} <span class="unit">W</span>
      </dd>
    </div>
  );
}

function Gear({ trainer: { gear, gear_count } }: { trainer: TrainerState }) {
  return (
    <>
      <dt>Gear</dt>
      <dd>
        <Shifted>{gear}</Shifted>
        <span class="spoken"> of {gear_count}</span>
      </dd>
      <dd class="gear-ladder" aria-hidden="true">
        {Array.from({ length: gear_count }, (_, i) => (
          <i key={i} class={i < gear ? 'is-in' : ''} />
        ))}
      </dd>
    </>
  );
}

/** Lights up for a moment when it changes: a shift is seen without the buttons coming back. */
function Shifted({ children }: { children: number }) {
  const first = useRef(children);
  if (children !== first.current) first.current = NaN; // from now on every one is a change
  return (
    <span key={children} class={Number.isNaN(first.current) ? 'shifted' : ''}>
      {children}
    </span>
  );
}

function Road() {
  const route = useModel((s) => s.route);
  const telemetry = useModel((s) => s.telemetry);
  return (
    <div class={`plate road ${route ? '' : 'road-free'}`}>
      {route && <Course route={route} telemetry={telemetry} />}
      <dl class="ridden">
        <Clock elapsedS={telemetry && telemetry.session_elapsed_s} />
        <Figure
          class="distance"
          name="Distance"
          unit="km"
          value={formatDistance(telemetry && telemetry.distance_m)}
        />
      </dl>
      <dl class="figure-pair">
        <Figure
          name="Gradient"
          unit="%"
          value={formatGradient(telemetry && telemetry.gradient_pct)}
        />
        <Figure
          name="Speed"
          unit="km/h"
          value={formatSpeed(telemetry && telemetry.speed_mps)}
        />
      </dl>
    </div>
  );
}

/** Its label is the state of the recording, which is what the time is the length of. */
function Clock({ elapsedS }: { elapsedS: number | null }) {
  const session = useModel((s) => (s.connection.state === 'connected' ? s.session : null));
  return (
    <div class="figure clock" data-session={session}>
      <dt>
        <span class={session === null ? '' : 'spoken'}>Time</span>
        {session === 'riding' && <span class="recording"><span>Recording</span></span>}
        {session === 'paused' && <span class="on-hold"><span>Paused</span></span>}
      </dt>
      <dd>{formatDuration(elapsedS)}</dd>
    </div>
  );
}

function Course({
  route,
  telemetry,
}: {
  route: RouteLoaded;
  telemetry: TelemetryState | null;
}) {
  const road = useMemo(() => createRoadAhead(route), [route]);
  const profile = useMemo(() => createProfile(route), [route]);
  const position = telemetry?.route_position_m ?? null;
  const ghostAheadM = useModel((s) => s.ghost?.aheadM ?? null);
  return (
    <dl class="course-ahead">
      <dt class="spoken">Road ahead</dt>
      <dd class="cue">
        {position !== null && <Announcement cue={road.cue(position)} isLoop={route.is_loop} />}
      </dd>
      <dd class="ahead" aria-hidden="true">
        {position !== null && <Picture view={road.view(position, ghostAheadM)} />}
      </dd>
      <dt class="spoken">Course</dt>
      <dd class="whole">
        <ElevationProfile profile={profile} position={position} />
        {telemetry && position !== null && (
          <span>
            {formatLeft(road.leftM(position))}
            {route.is_loop && (
              <span class="lap"> of lap {lapNumber(telemetry.distance_m, position, route)}</span>
            )}
          </span>
        )}
      </dd>
    </dl>
  );
}

function Announcement({ cue, isLoop }: { cue: Cue; isLoop: boolean }) {
  const { kind, inM, lengthM, gradientPct } = cue;
  const steepness = `${formatWhole(gradientPct).replace('-', '−')}%`;
  if (kind === 'flat') {
    return (
      <>
        <Icon name="level" />
        <strong>{isLoop ? 'Flat all the way round' : 'Flat to the finish'}</strong>
      </>
    );
  }
  return (
    <>
      <Icon name={kind} />
      {inM > 0 ? (
        <>
          <strong>
            <span class="kind">{kind === 'climb' ? 'Climb' : 'Descent'} </span>
            in {formatStretch(inM)}
          </strong>
          <span>
            {steepness} for {formatStretch(lengthM)}
          </span>
        </>
      ) : (
        <>
          <strong>
            {formatStretch(lengthM)} to {kind === 'climb' ? 'the top' : 'the bottom'}
          </strong>
          <span>{steepness}</span>
        </>
      )}
    </>
  );
}

/** The next two kilometres from the side. The steeper it climbs, the lighter it is. */
function Picture({ view: { shades, line, rider, ghost, finishX } }: { view: View }) {
  return (
    <>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none">
        {shades.map((path, i) => path !== '' && <path key={i} class={`shade-${i}`} d={path} />)}
        <path class="surface" d={line} />
      </svg>
      {finishX !== null && <span class="finish" style={{ left: `${finishX * 100}%` }} />}
      {ghost && (
        <span
          class="profile-rider profile-ghost"
          style={{ left: `${ghost.x * 100}%`, height: `${ghost.y * 100}%` }}
        />
      )}
      <span
        class="profile-rider"
        style={{ left: `${rider.x * 100}%`, height: `${rider.y * 100}%` }}
      />
    </>
  );
}

const formatLeft = (metres: number): string => `${(metres / 1000).toFixed(1)} km left`;

const lapNumber = (distanceM: number, positionM: number, route: RouteLoaded): number =>
  Math.max(0, Math.round((distanceM - positionM) / route.total_distance_m)) + 1;
