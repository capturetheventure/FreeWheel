import type { Effort } from '../../net/protocol';
import { groupEfforts } from '../efforts';
import { formatDuration } from '../format';

/** Every climb of the ride, and its laps, with the best time for each. */
export function EffortsOutcome({ efforts }: { efforts: Effort[] }) {
  if (efforts.length === 0) return null;
  return (
    <section class="outcome" aria-label="Climbs and laps">
      <h2>Climbs and laps</h2>
      <dl class="effort-list">
        {groupEfforts(efforts).map(({ name, timeS, notes, record }, i) => (
          <div key={i} data-record={record}>
            <dt>{name}</dt>
            <dd class="effort-time">{formatDuration(timeS)}</dd>
            <dd class="effort-result">{notes.join('. ')}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
