import { useEffect, useMemo, useState } from 'preact/hooks';
import type { WorkoutInfo } from '../../net/protocol';
import { WorkoutProfile } from '../components/WorkoutProfile';
import { formatDuration, formatWhole } from '../format';
import { useModel } from '../useModel';
import { formatLength, judge, nowIn, pictureOfWorkout, type Now } from '../workouts';

const DONE_MS = 15_000;

/** During a workout: what to hold, for how long, and what comes next. */
export function WorkoutPlate() {
  const workouts = useModel((s) => s.workouts);
  const state = useModel((s) => s.workout);
  const now = nowIn(workouts, state);
  if (state?.state === 'finished') return <Done />;
  const workout = workouts?.find(({ id }) => id === state?.workout_id);
  if (!now || !workout) return null;
  return (
    <section class="plate workout" aria-label="Workout">
      <p class="workout-name" data-zone={now.zone ?? 'free'}>
        <strong>{now.name}</strong>
        {now.segment.cadence_rpm !== null && <span>{now.segment.cadence_rpm} rpm</span>}
      </p>
      <dl class="workout-now">
        <div>
          <dt>{now.targetW === null ? 'Power' : 'Target'}</dt>
          <dd>
            {now.targetW ?? 'Free'}
            {now.targetW !== null && <span class="unit"> W</span>}
          </dd>
        </div>
        <div>
          <dt>Left</dt>
          <dd>{formatDuration(now.leftS)}</dd>
        </div>
      </dl>
      <Held targetW={now.targetW} />
      {now.note !== null && <p class="workout-note">{now.note}</p>}
      <Next now={now} />
      <Whole workout={workout} progress={now.progress} leftS={state?.workout_left_s ?? 0} />
      <p class="spoken" role="status">
        {now.name}
        {now.targetW !== null && now.segment.kind === 'steady' && `, ${now.targetW} watts`}
      </p>
    </section>
  );
}

/** The power on the dashboard, an average over a few seconds, against the target. */
function Held({ targetW }: { targetW: number | null }) {
  const watts = useModel((s) => s.telemetry?.power_w ?? null);
  const paused = useModel((s) => s.session === 'paused');
  if (targetW === null || watts === null || paused) {
    return (
      <p class="workout-held">
        <span class="wordy">
          {paused ? 'Waiting for you.' : targetW === null && 'The road sets the resistance.'}
        </span>
      </p>
    );
  }
  const hold = judge(watts, targetW);
  const off = Math.abs(Math.round(watts) - targetW);
  return (
    <p class="workout-held" data-hold={hold}>
      <span class="wordy">You: {formatWhole(watts)} W, </span>
      {hold === 'on' ? 'on target' : `${off} W ${hold}`}
    </p>
  );
}

function Next({ now: { next, countIn } }: { now: Now }) {
  let what = 'The end of the workout';
  if (next) {
    const { segment, targetW } = next;
    const power =
      targetW === null
        ? 'Ride freely'
        : segment.kind === 'ramp'
          ? `From ${targetW} W, ${segment.end! > segment.start! ? 'rising' : 'falling'}`
          : `${targetW} W`;
    what = `${power} for ${formatLength(segment.duration_s)}`;
  }
  return (
    <p class="workout-next" data-soon={countIn !== null}>
      {countIn === null ? <span>Next</span> : <strong>{countIn}</strong>}
      {what}
    </p>
  );
}

function Whole({
  workout,
  progress,
  leftS,
}: {
  workout: WorkoutInfo;
  progress: number;
  leftS: number;
}) {
  const picture = useMemo(() => pictureOfWorkout(workout), [workout]);
  return (
    <div class="workout-whole">
      <WorkoutProfile picture={picture} progress={progress} />
      <span class="wordy">{formatDuration(leftS)} left</span>
    </div>
  );
}

function Done() {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), DONE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div class="resistance-note" role="status">
      <p>Workout done. Ride on as long as you like: the road sets the resistance again.</p>
    </div>
  );
}
