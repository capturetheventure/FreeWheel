import { Vector3 } from 'three/webgpu';
import type { GhostLoaded } from '../net/protocol';
import type { Ghost } from '../rider/ghost';
import { emptySample, type Route } from '../route/route';
import type { World } from '../world';
import { GhostTrack } from './ghostTrack';
import type { RideState } from './rideState';

/** Beside the rider's line, towards the middle of the road: on the other side is the gutter. */
const BESIDE_M = 1;
const HALF_WHEELBASE = 0.5;
/** Beside the rider only a hint of it is left, and from here on it is all there, metres. */
const BESIDE_SHARE = 0.18;
const CLEAR_M = [1.5, 4.5] as const;
/** The same for the camera, which must not look through it from within. */
const CAMERA_M = [2, 5] as const;
/** Farther than this it is a dot, and beyond that the land isn't built. */
const FAR_M = [350, 450] as const;
/** How long it takes to fade away where its ride ended, seconds. */
const LEAVING_S = 4;

/** How much of the ghost is seen, from 0 to 1. */
export function ghostShare(place: { fromRider: number; fromCamera: number; overS: number }): number {
  const { fromRider, fromCamera, overS } = place;
  return (
    (BESIDE_SHARE + (1 - BESIDE_SHARE) * smooth(fromRider, CLEAR_M)) *
    smooth(fromCamera, CAMERA_M) *
    (1 - smooth(fromRider, FAR_M)) *
    (1 - Math.min(Math.max(overS / LEAVING_S, 0), 1))
  );
}

/** Where the ghost rides, metres right of the middle of the road. */
export const ghostLine = (ridingLine: number): number =>
  Math.sign(ridingLine) * (Math.abs(ridingLine) - BESIDE_M);

export interface GhostScene {
  dt: number;
  route: Route;
  world: Pick<World, 'roadHeight' | 'ridingLine'>;
  ride: Pick<RideState, 'elapsed' | 'lapsBefore'>;
  /** The ride in progress. `null`: there is none, or it isn't what is seen. */
  rideId: string | null;
  rider: Vector3;
  ftpW: number;
}

/** Has the figure of the ghost ride where the earlier ride was at the same time. */
export class GhostRide {
  private loaded: GhostLoaded | null = null;
  private track: { of: GhostLoaded; on: Route; track: GhostTrack } | null = null;
  private readonly position = new Vector3();
  private readonly previous = new Vector3();
  private readonly sample = emptySample();
  private wasThere = false;
  /** `null`: nowhere. */
  private place: { fromRider: number; overS: number } | null = null;

  constructor(private readonly figure: Pick<Ghost, 'update' | 'fade'>) {}

  load(message: GhostLoaded): void {
    this.loaded = message;
  }

  /** Once per frame, after the rider. */
  update(scene: GhostScene): void {
    this.place = null;
    const track = this.trackOn(scene.route, scene.rideId);
    const overS = track ? scene.ride.elapsed - track.endS : Infinity;
    if (!track || overS >= LEAVING_S) {
      this.wasThere = false;
      return;
    }
    const { route, world, ride, dt, rider } = scene;
    const now = track.at(ride.elapsed);
    const at = now.distance - ride.lapsBefore;
    const line = ghostLine(world.ridingLine);
    const road = route.sample(at, this.sample);
    const front = world.roadHeight(at + HALF_WHEELBASE, line);
    const rear = world.roadHeight(at - HALF_WHEELBASE, line);
    const { position, previous } = this;
    position.set(
      road.east + Math.cos(road.heading) * line,
      road.elevation + (front + rear) / 2,
      -road.north + Math.sin(road.heading) * line,
    );
    const fromRider = position.distanceTo(rider);
    this.place = { fromRider, overS };
    // Out of sight there is no need to move its legs.
    if (fromRider >= FAR_M[1]) {
      this.wasThere = false;
      return;
    }
    const moved = this.wasThere ? position.distanceTo(previous) : 0;
    previous.copy(position);
    this.wasThere = true;
    this.figure.update({
      dt,
      travelled: moved < 20 ? moved : 0, // farther: it was put there
      position,
      heading: road.heading,
      gradient: road.gradient + (front - rear) / (2 * HALF_WHEELBASE),
      curvature: route.curvature(at),
      speedMps: now.speed,
      cadenceRpm: now.cadence,
      powerW: now.power,
      ftpW: scene.ftpW,
    });
  }

  /** Before every picture, as there may be two from different places in one frame. */
  shade(camera: Vector3, exposure: number): void {
    const { place } = this;
    const share = place && ghostShare({ ...place, fromCamera: this.position.distanceTo(camera) });
    this.figure.fade(share ?? 0, exposure);
  }

  private trackOn(route: Route, rideId: string | null): GhostTrack | null {
    const { loaded } = this;
    if (!loaded?.ghost || rideId === null || loaded.for_ride !== rideId) return null;
    if (this.track?.of !== loaded || this.track.on !== route) {
      const track = new GhostTrack(loaded.ghost, route.isLoop ? Infinity : route.length);
      this.track = { of: loaded, on: route, track };
    }
    return this.track.track;
  }
}

function smooth(value: number, [from, to]: readonly [number, number]): number {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
}
