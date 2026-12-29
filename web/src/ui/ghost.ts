import type { GhostLoaded, GhostRide, GhostsList, RouteLoaded, TelemetryState } from '../net/protocol';
import { GhostTrack } from '../ride/ghostTrack';
import { formatDistance, formatDuration, formatStart, inWords } from './format';

/** The two choices that aren't a ride. */
export const NO_GHOST = 'off';
export const BEST_GHOST = 'best';

/** As `RESTLESS_S` in `bridge/records.py`: a difference in whole seconds must not flicker. */
const RESTLESS_S = 0.75;
/** Both have only just set off: there is nothing to tell yet. */
const FROM_M = 50;
/** How long it is worth saying that the ghost never got this far, in riding time. */
const BEYOND_S = 15;

/** How the ride compares with the ghost's. */
export interface GhostLook {
  /** Whole seconds behind it, below 0 ahead. `null`: not yet, or its ride ended before here. */
  behindS: number | null;
  /** The rider is where the ghost never got to, and has only just come there. */
  beyond: boolean;
  /** How far ahead on the road it is, metres. `null` once it is gone. */
  aheadM: number | null;
}

/** Compares the ride in progress with the ghost's, at every telemetry. */
export class GhostWatch {
  private loaded: GhostLoaded | null = null;
  private track: GhostTrack | null = null;
  /** Where the road ends, if it does. */
  private limitM = Infinity;
  private behindS: number | null = null;
  private beyondSince: number | null = null;

  load(message: GhostLoaded, route: RouteLoaded | null): void {
    this.loaded = message;
    this.limitM = route && !route.is_loop ? route.total_distance_m : Infinity;
    this.track = message.ghost && new GhostTrack(message.ghost, this.limitM);
    this.behindS = this.beyondSince = null;
  }

  look(
    now: Pick<TelemetryState, 'ride_id' | 'session_elapsed_s' | 'distance_m'>,
  ): GhostLook | null {
    const { track, loaded } = this;
    const { session_elapsed_s: elapsed } = now;
    if (!track || elapsed === null || loaded?.for_ride !== now.ride_id) return null;
    // The distance counts on where the road has ended.
    const distance = Math.min(now.distance_m, this.limitM);
    const aheadM = elapsed <= track.endS ? track.at(elapsed).distance - distance : null;
    const then = track.timeAt(distance);
    if (then === null || distance > track.endM) {
      this.beyondSince ??= elapsed;
      this.behindS = null;
      return { behindS: null, beyond: elapsed - this.beyondSince < BEYOND_S, aheadM };
    }
    // Both got to the end of the road. What was between them there stands.
    if (distance === this.limitM) return { behindS: this.behindS, beyond: false, aheadM };
    if (distance < FROM_M) return { behindS: null, beyond: false, aheadM };
    const behind = elapsed - then;
    if (this.behindS === null || Math.abs(behind - this.behindS) >= RESTLESS_S) {
      this.behindS = Math.round(behind);
    }
    return { behindS: this.behindS, beyond: false, aheadM };
  }
}

/** Says whose lead it is: the plate of a climb has seconds too, against another time. */
export function ghostNote(look: GhostLook | null): string | null {
  if (!look) return null;
  if (look.beyond) return 'Farther than your ghost got';
  if (look.behindS === null) return null;
  if (look.behindS === 0) return 'Level with your ghost';
  return look.behindS < 0
    ? `${inWords(-look.behindS)} ahead of your ghost`
    : `${inWords(look.behindS)} behind your ghost`;
}

/** The rides this rider can have as a ghost on this route: the best one first, then the newest. */
export function ghostsFor(
  ghosts: GhostsList | null,
  route: RouteLoaded | null,
  profileId: string | null | undefined,
): GhostRide[] {
  if (!ghosts || !route || ghosts.route_id !== route.id || profileId == null) return [];
  return ghosts.rides.filter((ride) => ride.profile_id === profileId);
}

/** The ride that will ride along. The bridge goes by the same rule. */
export function chosenGhost(choice: string, rides: GhostRide[]): GhostRide | null {
  if (choice === NO_GHOST) return null;
  return rides.find(({ ride_id }) => ride_id === choice) ?? rides.find(({ best }) => best) ?? null;
}

export const ghostName = (ride: GhostRide): string => formatStart(ride.started_at);

export function ghostFigures(ride: GhostRide, isLoop: boolean): string {
  if (ride.lap_s === null) {
    return `${formatDistance(ride.distance_m)} km in ${formatDuration(ride.duration_s)}`;
  }
  return `${isLoop ? 'First lap' : 'Whole route'} in ${formatDuration(ride.lap_s)}`;
}
