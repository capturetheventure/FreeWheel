import { noticeOf, type EffortNotice } from '../efforts';
import { formatDuration, formatStretch } from '../format';
import { useModel } from '../useModel';

/** The climb ahead, how it is going, and what came of it. Nothing in between. */
export function EffortPlate() {
  const route = useModel((s) => s.route);
  const efforts = useModel((s) => s.efforts);
  const telemetry = useModel((s) => s.telemetry);
  const notice = noticeOf(route, efforts, telemetry);
  return (
    <>
      {notice && <Plate notice={notice} />}
      <p class="spoken" role="status">
        {notice && spoken(notice)}
      </p>
    </>
  );
}

function Plate({ notice }: { notice: EffortNotice }) {
  const note = notice.at === 'foot' ? about(notice) : notice.note;
  const timeS = notice.at === 'foot' ? notice.bestS : notice.timeS;
  return (
    <section
      class="plate timed"
      aria-label="Climbs and laps"
      data-record={notice.at === 'end' && notice.record}
    >
      <p class="timed-name">{notice.name}</p>
      {note !== '' && (
        <p class="timed-note" data-ahead={notice.at === 'way' && notice.ahead}>
          {note}
        </p>
      )}
      {timeS !== null && (
        <p class="timed-time">
          {notice.at === 'foot' && <span class="unit">Your best</span>}
          {formatDuration(timeS)}
        </p>
      )}
    </section>
  );
}

const about = ({ lengthM, averagePct }: EffortNotice & { at: 'foot' }): string =>
  `${formatStretch(lengthM)} at ${averagePct.toFixed(0)}%`;

/** Not on the way, where it would never stop. */
function spoken(notice: EffortNotice): string {
  if (notice.at === 'foot') return `${notice.name}, ${about(notice)}`;
  if (notice.at === 'way') return '';
  return `${notice.name}: ${formatDuration(notice.timeS)}. ${notice.note}`;
}
