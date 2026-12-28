import type { WorkoutResult } from '../../net/protocol';
import { Button } from '../components/controls';
import { WorkoutProfile } from '../components/WorkoutProfile';
import { formatWhole } from '../format';
import { LIMITS } from '../settings';
import { useActions, useModel } from '../useModel';
import { outcomeOf, pictureOf, suggestionOf } from '../workouts';

/** What came of the workout: the targets as blocks, and a line for what was ridden. */
export function WorkoutOutcome({
  result,
  profileId,
}: {
  result: WorkoutResult;
  /** Whose ride it was, if that is known. */
  profileId: string | null;
}) {
  const { name, ftp_w, intensity_pct, parts } = result;
  const total = parts.reduce((sum, { duration_s }) => sum + duration_s, 0);
  const picture = pictureOf(
    parts.map(({ duration_s, target_w }) => {
      const power = target_w === null ? null : target_w / ftp_w;
      return { seconds: duration_s, start: power, end: power };
    }),
    Math.max(0, ...parts.map(({ power_w }) => power_w / ftp_w)),
  );
  let at = 0;
  return (
    <section class="workout-outcome" aria-label="Workout">
      <h2>{name}</h2>
      <p>{outcomeOf(result)}</p>
      {parts.length > 0 && (
        <figure>
          <WorkoutProfile picture={picture}>
            {parts.map(({ duration_s, power_w }, i) => {
              const left = (at / total) * 100;
              at += duration_s;
              return (
                <span
                  key={i}
                  class="workout-ridden"
                  style={{
                    left: `${left}%`,
                    width: `${(duration_s / total) * 100}%`,
                    bottom: `${picture.heightOf(power_w / ftp_w)}%`,
                  }}
                />
              );
            })}
          </WorkoutProfile>
          <figcaption>
            Blocks: targets. White: your average power in each. At {formatWhole(intensity_pct)} %, with
            an FTP of {ftp_w} W.
          </figcaption>
        </figure>
      )}
      <Suggestion result={result} profileId={profileId} />
    </section>
  );
}

/** After a test. The rider decides. */
function Suggestion({
  result: { suggested_ftp_w },
  profileId,
}: {
  result: WorkoutResult;
  profileId: string | null;
}) {
  const model = useActions();
  // Another rider may be the active one here by now.
  const owner = useModel((s) => s.riders?.profiles.find(({ id }) => id === profileId) ?? null);
  const current = useModel((s) => s.rider.ftpW);
  const ftpW = profileId === null ? current : owner?.ftp_w;
  if (suggested_ftp_w === null || ftpW === undefined) return null;
  const { min, max } = LIMITS.ftpW;
  const watts = Math.min(Math.max(suggested_ftp_w, min), max);
  const says = suggestionOf(watts, ftpW, owner?.name);
  if (watts === ftpW) return <p role="status">{says}</p>;
  return (
    <div class="workout-suggestion">
      <p>{says}</p>
      <Button onPress={() => model.setRider({ ftpW: watts }, profileId ?? undefined)}>
        Use {watts} W
      </Button>
    </div>
  );
}
