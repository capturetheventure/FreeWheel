import type { ComponentChildren } from 'preact';
import type { Picture } from '../workouts';

/** A workout from the side: how hard over time, with a line at FTP. `progress` is 0 to 1. */
export function WorkoutProfile({
  picture: { shapes, heightOf },
  progress = null,
  children,
}: {
  picture: Picture;
  progress?: number | null;
  children?: ComponentChildren;
}) {
  return (
    <div class="workout-profile" aria-hidden="true">
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none">
        {shapes.map(({ zone, path }, i) => (
          <path key={i} class={`zone-${zone}`} d={path} />
        ))}
      </svg>
      <span class="workout-ftp" style={{ bottom: `${heightOf(1)}%` }} />
      {children}
      {progress !== null && (
        <>
          <span class="workout-past" style={{ width: `${progress * 100}%` }} />
          <span class="workout-here" style={{ left: `${progress * 100}%` }} />
        </>
      )}
    </div>
  );
}
