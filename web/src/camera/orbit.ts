import { MathUtils } from 'three/webgpu';
import { angleDelta } from '../route/route';

/** Where the camera is, seen from the rider. */
export interface Placement {
  /** Turned round the rider by this much, radians, positive to the right. */
  yaw: number;
  /** Angle above the rider's hips, radians. */
  lift: number;
  /** From the rider's hips, metres. */
  distance: number;
}

/** What is worth remembering. Everyone starts out looking at the road ahead. */
export type Framing = Pick<Placement, 'lift' | 'distance'>;

/** 5.6 m behind and 2.3 m above the road, which is 1.2 m above the hips. */
export const BEHIND_RIDER: Readonly<Placement> = {
  yaw: 0,
  lift: Math.atan2(1.2, 5.6),
  distance: Math.hypot(5.6, 1.2),
};

/** From the height of the hips to high above, but never straight down. */
export const LIFT = { min: 0, max: MathUtils.degToRad(68) } as const;
/** Closer than this, the bike no longer fits into the picture. */
export const DISTANCE = { min: 3.3, max: 12 } as const;

/** Radians per second at which a held key turns, and how quickly it gets there. */
const TURN_SPEED = 1.6;
const TURN_TAU = 0.12;
/** However short the press, it turns for this long: a remote's press can be over before a frame is drawn. */
const SHORTEST_PRESS_S = 0.1;
/** For a remote that can only be clicked: about 25 degrees at a time. */
export const CLICK_S = 0.28;
const RESET_TAU = 0.18;
/** Dragging across the shorter side of the window goes half way round. */
const DRAG_TURN = Math.PI;

/**
 * The camera is never quite still: a few degrees to and fro, so slowly that it
 * is felt more than seen. Two periods that don't fit into each other each.
 */
const DRIFT = { yaw: MathUtils.degToRad(4), lift: MathUtils.degToRad(1.2), distance: 0.035 };
/** Seconds until it drifts at full pace again after the rider has let go. */
const DRIFT_TAU = 2;
/** Switched on or off, it comes and goes in about this time. */
const SWITCH_TAU = 0.4;

export type Side = 'left' | 'right';

/**
 * The rider's say in where the chase camera is. What is dragged follows the
 * hand at once and stays; only a reset is eased. Call `update` once per frame.
 */
export class Orbit {
  /** Whether the camera drifts about its place by itself. */
  drifts = false;
  private readonly at: Placement;
  private readonly held = new Set<Side>();
  /** Seconds that the latest press still counts, held or not. */
  private readonly pressed = { left: 0, right: 0 };
  private grabbed = false;
  private turning = 0;
  private resetting = false;
  private pace = 0;
  private phase = 0;
  /** How much of the drift there is, 0 to 1. */
  private strength = 0;

  constructor(
    framing?: Framing,
    /** Told when the rider has settled on a framing, `undefined` for the usual one. */
    private readonly remember: (framing: Framing | undefined) => void = () => {},
  ) {
    this.at = { ...BEHIND_RIDER, ...(framing && within(framing)) };
  }

  /** As the rider has set it, without the drift. */
  get placement(): Readonly<Placement> {
    return this.at;
  }

  get isDefault(): boolean {
    return this.at.yaw === 0 && this.isUsualFraming;
  }

  private get isUsualFraming(): boolean {
    const { lift, distance } = this.at;
    return lift === BEHIND_RIDER.lift && distance === BEHIND_RIDER.distance;
  }

  /** At once behind the rider. What is held stays held. */
  begin(): void {
    Object.assign(this.at, BEHIND_RIDER);
    this.turning = 0;
    this.resetting = false;
  }

  /** Turns at least for `atLeastS`, however soon it is let go. Quick presses add up. */
  hold(side: Side, on: boolean, atLeastS = SHORTEST_PRESS_S): void {
    if (on && !this.held.has(side)) this.pressed[side] += atLeastS;
    if (on) this.held.add(side);
    else this.held.delete(side);
  }

  isHeld(side: Side): boolean {
    return this.held.has(side);
  }

  release(): void {
    this.held.clear();
    this.pressed.left = this.pressed.right = 0;
  }

  /** A hand on the picture: nothing else moves the camera meanwhile. */
  grab(): void {
    this.grabbed = true;
    this.resetting = false;
    this.turning = 0;
  }

  letGo(): void {
    this.grabbed = false;
    this.settle();
  }

  /**
   * Moves the picture with the hand, in pixels: to the right turns the camera
   * to the left, down raises it. `span` is the window's shorter side.
   */
  drag(right: number, down: number, span: number): void {
    this.resetting = false;
    const turn = DRAG_TURN / Math.max(span, 1);
    this.at.yaw = angleDelta(0, this.at.yaw - right * turn);
    this.frame({ lift: this.at.lift + down * turn, distance: this.at.distance });
  }

  /** Multiplies the distance. */
  zoom(factor: number): void {
    this.resetting = false;
    this.pace = 0;
    this.frame({ lift: this.at.lift, distance: this.at.distance * factor });
  }

  /** Hands over a framing that was changed by zooming. */
  settle(): void {
    if (this.resetting) return;
    const { lift, distance } = this.at;
    this.remember(this.isUsualFraming ? undefined : { lift, distance });
  }

  /** Eases back behind the rider. */
  reset(): void {
    this.resetting = true;
    this.turning = 0;
    this.remember(undefined);
  }

  update(dt: number): void {
    this.turn(dt);
    if (this.resetting) this.goBack(dt);
    const busy = this.grabbed || this.held.size > 0 || this.turning !== 0 || this.resetting;
    this.pace = busy ? 0 : this.pace + (1 - this.pace) * (1 - Math.exp(-dt / DRIFT_TAU));
    this.phase += dt * this.pace;
    const wanted = Number(this.drifts);
    this.strength += (wanted - this.strength) * (1 - Math.exp(-dt / SWITCH_TAU));
    if (Math.abs(wanted - this.strength) < 0.001) this.strength = wanted;
  }

  /** Where the camera is right now, drift included. */
  now(): Placement {
    const { yaw, lift, distance } = this.at;
    if (this.strength === 0) return { yaw, lift, distance };
    const sway = (a: number, b: number) =>
      this.strength *
      (0.65 * Math.sin((2 * Math.PI * this.phase) / a) + 0.35 * Math.sin((2 * Math.PI * this.phase) / b));
    return {
      yaw: yaw + DRIFT.yaw * sway(47, 29),
      lift: lift + DRIFT.lift * sway(61, 37),
      distance: distance * (1 + DRIFT.distance * sway(71, 43)),
    };
  }

  private turn(dt: number): void {
    /** For how much of this frame. One that takes long must not make a short press a long one. */
    const turns = (side: Side) => {
      const left = this.pressed[side];
      this.pressed[side] = Math.max(left - dt, 0);
      return this.held.has(side) || left > dt ? 1 : left > 0 ? left / dt : 0;
    };
    const wanted = turns('right') - turns('left');
    const way = this.grabbed ? 0 : wanted;
    if (way !== 0) this.resetting = false;
    this.turning += (way * TURN_SPEED - this.turning) * (1 - Math.exp(-dt / TURN_TAU));
    if (way === 0 && Math.abs(this.turning) < 0.01) this.turning = 0;
    if (this.turning !== 0) this.at.yaw = angleDelta(0, this.at.yaw + this.turning * dt);
  }

  private goBack(dt: number): void {
    const { at } = this;
    const left = Math.exp(-dt / RESET_TAU);
    at.yaw *= left; // between -π and π, so this is the short way
    at.lift = BEHIND_RIDER.lift + (at.lift - BEHIND_RIDER.lift) * left;
    at.distance = BEHIND_RIDER.distance + (at.distance - BEHIND_RIDER.distance) * left;
    const off = Math.abs(at.yaw) + Math.abs(at.lift - BEHIND_RIDER.lift);
    if (off > 0.002 || Math.abs(at.distance - BEHIND_RIDER.distance) > 0.01) return;
    Object.assign(at, BEHIND_RIDER);
    this.resetting = false;
  }

  private frame(framing: Framing): void {
    Object.assign(this.at, within(framing));
  }
}

function within({ lift, distance }: Framing): Framing {
  return {
    lift: MathUtils.clamp(lift, LIFT.min, LIFT.max),
    distance: MathUtils.clamp(distance, DISTANCE.min, DISTANCE.max),
  };
}
