import { Orbit, type Side } from '../camera/orbit';
import type { Route } from '../route/route';

/** 80 km/h, and 15 for a closer look. */
export const TOP_SPEED = 80 / 3.6;
export const SLOW_SPEED = 15 / 3.6;
export const JUMP_M = 1000;
/** On a loop, how far before the end of the lap "to the end" goes, to see the road close. */
export const BEFORE_LAP_END_M = 100;

/** Up to top speed within two seconds, and from there to a stop within one. */
const ACCELERATION = 13;
const BRAKING = 30;
const END_BRAKING = 15;
/** The last bit of a change of speed is eased, in seconds. */
const EASE_TAU = 0.15;
/** A longer frame is a hidden tab or a debugger pause. */
const MAX_FRAME_S = 0.25;

/** What can be held down. */
export type Control = 'forward' | 'back' | 'left' | 'right' | 'slow';
export type Jump = 'start' | 'end' | 'ahead' | 'behind';

type Road = Pick<Route, 'length' | 'isLoop' | 'wrap' | 'sample'>;

/**
 * Travelling along a route without a ride, to look at it. Stands in for
 * `RideState` while it is on, and has nothing to do with the bridge.
 *
 * Call `begin` with the road, then `update` once per rendered frame.
 */
export class RouteTest {
  /** The road being travelled, `null` while the mode is off. */
  road: Road | null = null;
  /** Metres along the route. On a loop it counts on across laps, below 0 too. */
  position = 0;
  /** Metres per second, negative when going backward. */
  speed = 0;
  cadence = 0;
  power = 0;
  /** As in `RideState`: goes up when the rider was put somewhere else. */
  relocations = 0;
  /** Its own, so that the ride's camera is as the rider left it afterwards. */
  readonly camera = new Orbit();
  frames = new FrameMeter();

  private readonly held = new Set<Exclude<Control, Side>>();

  begin(road: Road, at: number): void {
    this.road = road;
    this.speed = this.cadence = this.power = 0;
    this.camera.begin();
    this.frames = new FrameMeter();
    this.put(at);
  }

  end(): void {
    this.road = null;
    this.release();
  }

  hold(control: Control, on: boolean): void {
    if (control === 'left' || control === 'right') this.camera.hold(control, on);
    else if (on) this.held.add(control);
    else this.held.delete(control);
  }

  isHeld(control: Control): boolean {
    if (control === 'left' || control === 'right') return this.camera.isHeld(control);
    return this.held.has(control);
  }

  /** Lets go of everything, as when the window loses the keyboard. */
  release(): void {
    this.held.clear();
    this.camera.release();
  }

  jump(to: Jump): void {
    const { road } = this;
    if (!road) return;
    // The lap in progress, so that a jump never seems to undo laps.
    const lap = road.isLoop ? Math.floor(this.position / road.length) * road.length : 0;
    switch (to) {
      case 'start':
        return this.put(lap);
      case 'end':
        return this.put(lap + road.length - (road.isLoop ? Math.min(BEFORE_LAP_END_M, road.length) : 0));
      case 'ahead':
        return this.put(this.position + JUMP_M);
      case 'behind':
        return this.put(this.position - JUMP_M);
    }
  }

  /** Turns the camera back to the road ahead. */
  lookAhead(): void {
    this.camera.reset();
  }

  update(dt: number): void {
    const { road } = this;
    if (!road) return;
    this.frames.frame(dt);
    const step = Math.min(dt, MAX_FRAME_S);
    this.move(road, step);
    this.camera.update(step);
  }

  private move(road: Road, step: number): void {
    const way = Number(this.held.has('forward')) - Number(this.held.has('back'));
    const wanted = way * (this.held.has('slow') ? SLOW_SPEED : TOP_SPEED);
    const { speed } = this;
    const faster = Math.abs(wanted) > Math.abs(speed) && wanted * speed >= 0;
    const most = (faster ? ACCELERATION : BRAKING) * step;
    const change = (wanted - speed) * (1 - Math.exp(-step / EASE_TAU));
    this.speed = speed + Math.min(Math.max(change, -most), most);
    if (Math.abs(this.speed - wanted) < 0.02) this.speed = wanted;
    if (!road.isLoop) {
      // In time for the end of the road.
      const left = this.speed > 0 ? road.length - this.position : this.position;
      const stoppable = Math.sqrt(2 * END_BRAKING * left);
      this.speed = Math.min(Math.max(this.speed, -stoppable), stoppable);
    }

    const next = this.position + this.speed * step;
    this.position = within(road, next);
    if (this.position !== next) this.speed = 0;

    const pedalling = way > 0 && this.speed > 0.5;
    this.cadence = pedalling ? cadenceAt(this.speed) : 0;
    this.power = pedalling ? 180 : 0;
  }

  private put(at: number): void {
    this.position = within(this.road!, at);
    this.speed = 0;
    this.relocations++;
  }
}

/** Loops go on in either direction, other routes stop at both ends. */
function within(road: Road, position: number): number {
  return road.isLoop ? position : Math.min(Math.max(position, 0), road.length);
}

/** What a rider would turn: 65 rpm at a crawl, 90 at 40 km/h, 110 at top speed. */
export function cadenceAt(mps: number): number {
  return Math.min(60 + 30 * Math.min(mps / 11, 1) + Math.max(mps - 11, 0) * 1.8, 110);
}

/** Shown as this often per second, so that it can be read. */
const REPORT_S = 0.5;

/** How the frames came during the last half second. */
export class FrameMeter {
  fps = 0;
  /** Milliseconds between two frames: the average, and the longest. */
  typical = 0;
  slowest = 0;
  private sum = 0;
  private count = 0;
  private most = 0;

  /** `dt` in seconds. True when there are new figures. */
  frame(dt: number): boolean {
    if (dt <= 0) return false;
    this.sum += dt;
    this.count++;
    this.most = Math.max(this.most, dt);
    if (this.sum < REPORT_S) return false;
    this.typical = (this.sum / this.count) * 1000;
    this.fps = this.count / this.sum;
    this.slowest = this.most * 1000;
    this.sum = this.count = this.most = 0;
    return true;
  }
}
