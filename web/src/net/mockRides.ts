import { mockFit } from './mockFit';
import type { SummaryFigures } from './mockRide';
import type {
  ClientCommand,
  Effort,
  Ride,
  RiderProfile,
  ScreenshotMoment,
  ServerMessage,
  WorkoutResult,
} from './protocol';

type Message = Pick<ServerMessage, 'type' | 'data'>;
type Refuse = (message: string) => void;

/** Past rides and their pictures, as the bridge would play them. */
export class MockRides {
  /** The ride in progress. */
  current: string | null = null;
  private last: string | null = null;
  private rides: Ride[];
  private readonly pictures = new Map<string, string>();

  constructor(
    /** What is being ridden; `null` in a free ride. */
    public routeName: string | null,
    private readonly emit: (message: Message) => void,
    private readonly filesAreGone = false,
    now = new Date(),
    private readonly findRider: (id: string | undefined) => RiderProfile | undefined = () => undefined,
  ) {
    this.rides = pastRides(routeName, now);
  }

  start(now = new Date()): void {
    this.current = `${now.toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-')}_mock`;
  }

  /** Returns the id of the ride if it was saved. */
  finish(
    figures: SummaryFigures,
    label: string | null,
    saved: boolean,
    workout: WorkoutResult | null = null,
    rider: RiderProfile | null = null,
    efforts: Effort[] = [],
  ): string | null {
    const id = this.current;
    this.current = null;
    this.last = saved ? id : null;
    if (id === null || !saved) return null;
    const started = new Date(Date.now() - figures.duration_s * 1000);
    this.rides.unshift({
      ...figures,
      id,
      started_at: started.toISOString(),
      label,
      profile_id: rider?.id ?? null,
      rider_name: rider?.name ?? null,
      route_name: this.routeName,
      workout,
      file_path: `(mock)/${id}.fit`,
      screenshots: this.shots(id),
      efforts,
    });
    // The bridge says this after the summary.
    queueMicrotask(() => this.publish(id));
    return id;
  }

  /** False if the command is none of ours. */
  handle(command: ClientCommand, refuse: Refuse): boolean {
    switch (command.type) {
      case 'rides.get_list': {
        const { limit, before = null, profile_id } = command.data;
        const rider = this.findRider(profile_id);
        if (profile_id !== undefined && !rider) {
          refuse("This rider isn't there any more. Choose another one.");
          return true;
        }
        const older = this.rides.filter(
          (ride) => (before === null || ride.id < before) && (!rider || isBy(rider, ride)),
        );
        this.emit({
          type: 'rides.list',
          data: {
            rides: older.slice(0, limit),
            has_more: older.length > limit,
            before,
            profile_id: profile_id ?? null,
          },
        });
        return true;
      }
      case 'rides.add_screenshot': {
        const { ride_id, moment, image } = command.data;
        if (ride_id !== this.current && ride_id !== this.last) {
          refuse('Pictures can only be added to the ride in progress.');
          return true;
        }
        this.pictures.set(`${ride_id}/${moment}`, image);
        this.change(ride_id, { screenshots: this.shots(ride_id) });
        return true;
      }
      case 'rides.set_label': {
        const { ride_id, label } = command.data;
        if (this.find(ride_id)) this.change(ride_id, { label: label?.trim() || null });
        else refuse("This ride isn't in the rides folder any more.");
        return true;
      }
      case 'rides.get_screenshot': {
        const { ride_id, moment } = command.data;
        const image = this.pictures.get(`${ride_id}/${moment}`);
        if (image === undefined) refuse("This picture isn't in the rides folder any more.");
        else this.emit({ type: 'rides.screenshot', data: { ride_id, moment, image } });
        return true;
      }
      case 'rides.get_file': {
        const { ride_id } = command.data;
        const ride = this.find(ride_id);
        if (!ride || this.filesAreGone) refuse("This ride isn't in the rides folder any more.");
        else {
          const content = btoa(String.fromCharCode(...mockFit(ride)));
          this.emit({ type: 'rides.file', data: { ride_id, file_name: `${ride_id}.fit`, content } });
        }
        return true;
      }
      default:
        return false;
    }
  }

  private shots(id: string): Ride['screenshots'] {
    return [...this.pictures.keys()]
      .filter((key) => key.startsWith(`${id}/`))
      .map((key) => {
        const moment = key.slice(id.length + 1) as ScreenshotMoment;
        return { moment, file_path: `(mock)/${id}.${moment}.jpg` };
      });
  }

  private find(id: string): Ride | undefined {
    return this.rides.find((ride) => ride.id === id);
  }

  private change(id: string, change: Partial<Ride>): void {
    this.rides = this.rides.map((ride) => (ride.id === id ? { ...ride, ...change } : ride));
    this.publish(id);
  }

  private publish(id: string): void {
    const ride = this.find(id);
    if (ride) this.emit({ type: 'rides.updated', data: ride });
  }
}

/** Those from before there were riders go by their label. */
const isBy = ({ id, name }: RiderProfile, ride: Ride): boolean =>
  ride.profile_id === null
    ? ride.label?.toLowerCase() === name.toLowerCase()
    : ride.profile_id === id;

function pastRides(routeName: string | null, now: Date): Ride[] {
  const rides: [daysAgo: number, label: string | null, km: number, minutes: number, watts: number][] =
    [
      [2, 'Alex', 31.2, 61, 188],
      [5, null, 18.4, 33, 214],
      [9, 'Long one with a name that needs two lines to fit', 62.7, 128, 171],
    ];
  return rides.map(([daysAgo, label, km, minutes, watts], i) => {
    const started = new Date(now.getTime() - daysAgo * 86_400_000);
    const id = `${started.toISOString().slice(0, 10)}_18-30-00`;
    return {
      id,
      started_at: started.toISOString(),
      label,
      profile_id: null,
      rider_name: null,
      route_name: routeName,
      workout:
        i === 1
          ? {
              ...{ name: 'Hard Halves', ftp_w: 230, intensity_pct: 100, completed: false, skipped: 0 },
              ...{ held_pct: 87, parts: [], suggested_ftp_w: null },
            }
          : null,
      duration_s: minutes * 60,
      distance_m: km * 1000,
      avg_power_w: watts,
      max_power_w: watts * 2.6,
      avg_hr_bpm: 141,
      avg_cadence_rpm: 87,
      energy_kj: (watts * minutes * 60) / 1000,
      elevation_gain_m: km * 9,
      file_path: `(mock)/${id}.fit`,
      screenshots: [],
      efforts: [],
    };
  });
}
