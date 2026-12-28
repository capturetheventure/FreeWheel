import { useEffect } from 'preact/hooks';
import type { Ride } from '../../net/protocol';
import { MOMENT_NAMES } from '../../photos/caption';
import { useActions, useModel } from '../useModel';

/** The pictures taken during the ride, to look at and to save. */
export function Pictures({ ride }: { ride: Ride }) {
  const model = useActions();
  const pictures = useModel((s) => s.pictures);
  const moments = ride.screenshots.map((shot) => shot.moment);
  useEffect(() => {
    for (const moment of moments) model.loadPicture(moment);
  }, [moments.join()]);
  if (moments.length === 0) return null;
  return (
    <section class="outcome" aria-label="Pictures">
      <h2>Pictures</h2>
      <ul class="pictures">
        {moments.map((moment) => (
          <li key={moment}>
            {pictures[moment] ? (
              <a
                href={pictures[moment]}
                download={`${ride.id}.${moment.replace('_', '-')}.jpg`}
                title={`Save “${MOMENT_NAMES[moment]}”`}
              >
                <img src={pictures[moment]} alt={MOMENT_NAMES[moment]} />
              </a>
            ) : (
              <span class="picture-empty" />
            )}
          </li>
        ))}
      </ul>
      <p class="note">
        Press a picture to save it. All of them are next to the ride's file.
      </p>
    </section>
  );
}
