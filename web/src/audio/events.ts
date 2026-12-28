import type { SessionState, TrainerState, WorkoutInfo, WorkoutState } from '../net/protocol';
import { nowIn } from '../ui/workouts';
import type { Cue } from './cues';

export interface Followed {
  session: SessionState;
  trainer: Pick<TrainerState, 'mode' | 'gear'> | null;
  workouts: WorkoutInfo[] | null;
  workout: WorkoutState | null;
}

/** Tells from one state of the ride and the next what has just happened. */
export class RideEvents {
  private last: Followed | null = null;

  next(state: Followed): { cue: Cue | null; shifted: boolean } {
    const { last } = this;
    const { session, trainer, workouts, workout } = state;
    this.last = { session, trainer, workouts, workout };
    if (last === null) return { cue: null, shifted: false };
    return {
      cue: last.session === session ? cueOfWorkout(last, state) : cueFor(last.session, session),
      // The gear is also reported when a trainer connects, and goes back to the
      // middle after a ride. In ERG it means nothing.
      shifted:
        session !== 'not_started' &&
        last.trainer !== null &&
        trainer !== null &&
        trainer.mode === 'sim' &&
        last.trainer.mode === 'sim' &&
        trainer.gear !== last.trainer.gear,
    };
  }
}

/** The end of the last segment is a change as well. Leaving the workout isn't: the rider did that. */
function cueOfWorkout(last: Followed, now: Followed): Cue | null {
  const [before, { workout }] = [last.workout, now];
  if (workout === before || workout === null || before?.state !== 'running') return null;
  if (workout.state === 'finished') return 'segment-changed';
  if (workout.state !== 'running') return null;
  if (workout.segment !== before.segment) return 'segment-changed';
  return isCountingIn(now) && !isCountingIn(last) ? 'segment-coming' : null;
}

const isCountingIn = ({ workouts, workout }: Followed) => nowIn(workouts, workout)?.countIn != null;

function cueFor(before: SessionState, now: SessionState): Cue | null {
  if (now === 'not_started') return 'ride-finished';
  if (now === 'paused') return 'ride-paused';
  // After a pause the ride itself comes back, which says enough.
  return before === 'not_started' ? 'ride-started' : null;
}
