import type { Profile } from '../profile';

/** The course from the side. `position` in metres puts the rider on it. */
export function ElevationProfile({
  profile,
  position,
}: {
  profile: Profile;
  position: number | null;
}) {
  const rider = position === null ? null : profile.at(position);
  return (
    <div class="profile" aria-hidden="true">
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none">
        <path d={profile.area} />
      </svg>
      {rider && (
        <>
          <svg
            class="profile-ridden"
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            style={{ clipPath: `inset(0 ${100 - rider.x * 100}% 0 0)` }}
          >
            <path d={profile.area} />
          </svg>
          <span
            class="profile-rider"
            style={{ left: `${rider.x * 100}%`, height: `${rider.y * 100}%` }}
          />
        </>
      )}
    </div>
  );
}
