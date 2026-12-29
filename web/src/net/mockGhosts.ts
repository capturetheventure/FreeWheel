import type {
  Effort,
  GhostRide,
  GhostTrackData,
  RiderProfile,
  RouteLoaded,
  ServerMessage,
  TelemetryState,
} from './protocol';

type Message = Pick<ServerMessage, 'type' | 'data'>;

const MIN_DISTANCE_M = 500;

interface Kept extends GhostRide {
  route_id: string;
  track: GhostTrackData;
}

/** Earlier rides as ghosts, by the rules of the bridge. Gone when the page is loaded again. */
export class MockGhosts {
  private route: RouteLoaded | null = null;
  private kept: Kept[] = [];
  private riding: { rider: RiderProfile; track: GhostTrackData } | null = null;
  private loaded: Message | null = null;

  constructor(private readonly emit: (message: Message) => void) {}

  changeRoute(route: RouteLoaded | null): void {
    this.route = route;
    this.publish();
  }

  /** For a page that connects, too. */
  publish(): void {
    const { route } = this;
    if (route) {
      const rides = this.kept
        .filter(({ route_id }) => route_id === route.id)
        .map(({ route_id: _, track: __, ...ride }) => ({ ...ride, best: this.best(ride.profile_id)?.ride_id === ride.ride_id }));
      this.emit({ type: 'ghosts.list', data: { route_id: route.id, rides } });
    }
    if (this.loaded) this.emit(this.loaded);
  }

  start(rideId: string, rider: RiderProfile | null): void {
    this.riding = null;
    if (!rider || !this.route) return;
    const track = { ride_id: rideId, started_at: new Date().toISOString(), distance_m: [], cadence_rpm: [], power_w: [] };
    this.riding = { rider, track };
    if (rider.ghost === 'off') return;
    const chosen = this.of(rider.id).find(({ ride_id }) => ride_id === rider.ghost) ?? this.best(rider.id);
    if (!chosen) return;
    this.loaded = { type: 'ghost.loaded', data: { for_ride: rideId, ghost: chosen.track } };
    this.emit(this.loaded);
  }

  step(now: Pick<TelemetryState, 'session_elapsed_s' | 'distance_m' | 'cadence_rpm' | 'power_w'>): void {
    const track = this.riding?.track;
    if (!track || now.session_elapsed_s === null) return;
    while (track.distance_m.length <= now.session_elapsed_s) {
      track.distance_m.push(now.distance_m);
      track.cadence_rpm.push(Math.round(now.cadence_rpm));
      track.power_w.push(Math.round(now.power_w));
    }
  }

  finish(saved: boolean, efforts: Effort[]): void {
    const { riding, route } = this;
    this.riding = this.loaded = null;
    if (!saved || !riding || !route) return;
    const { rider, track } = riding;
    const lap_s = efforts.find((e) => e.kind === 'lap' && e.lap === 1 && e.counts)?.time_s ?? null;
    const distance_m = track.distance_m.at(-1) ?? 0;
    if (lap_s === null && distance_m < MIN_DISTANCE_M) return;
    this.kept.unshift({
      ...{ route_id: route.id, track, ride_id: track.ride_id, profile_id: rider.id },
      ...{ started_at: track.started_at, duration_s: track.distance_m.length - 1, distance_m, lap_s },
      best: false,
    });
    queueMicrotask(() => this.publish());
  }

  private of(profileId: string): Kept[] {
    return this.kept.filter((ride) => ride.profile_id === profileId && ride.route_id === this.route?.id);
  }

  private best(profileId: string): Kept | undefined {
    const value = ({ lap_s, distance_m }: Kept) => (lap_s === null ? 1e9 - distance_m : lap_s);
    return this.of(profileId).sort((a, b) => value(a) - value(b))[0];
  }
}
