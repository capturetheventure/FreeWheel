import { MathUtils, PerspectiveCamera, Vector3 } from 'three/webgpu';
import { angleDelta } from '../route/route';
import { BEHIND_RIDER, DISTANCE, type Placement } from './orbit';

/** Of the hips above the road: what the camera goes round. */
const PIVOT = 1.1;
/** The picture is taken past the rider, towards the road ahead. */
const LOOK_AHEAD = 4;
/** By so much the rider is below the middle of the picture. */
const BELOW_MIDDLE = BEHIND_RIDER.lift - Math.atan2(1.2, 5.6 + LOOK_AHEAD);
/** At the smallest distance it is the other way round, or the wheels would be cut off. */
const ABOVE_MIDDLE_CLOSE = MathUtils.degToRad(5);
const HEADING_TAU = 0.55;
const SLOPE_TAU = 0.6;
const MIN_CLEARANCE = 0.9;
/** The ground must also stay this far below the line from the rider to the camera. */
const SIGHT_CLEARANCE = 0.3;
/** Where on that line to ask for the ground, as shares of it. */
const SIGHT_AT = [0.35, 0.5, 0.65, 0.8, 0.9] as const;
/** Going up for a bank beside the road, and coming down after it. */
const RISE_TAU = 0.15;
const SINK_TAU = 0.5;
/** Coming closer because of a tree beside the road, and going back after it. */
const APPROACH_TAU = 0.15;
const RETREAT_TAU = 1.2;
/** Not farther than this, as a share of the distance: that would look straight down. */
const MOST_RISE = 2;
const VERTICAL_FOV = 50;
/** Narrow windows widen the view rather than cropping the road away. */
const MIN_HORIZONTAL_FOV = 42;

export interface ChaseTarget {
  dt: number;
  position: Vector3;
  heading: number;
  gradient: number;
  /** Where the rider wants the camera. Behind them, if they have no wish. */
  placement?: Readonly<Placement>;
  groundHeight: (x: number, z: number) => number;
  /** How much of the way from the rider to the camera is free of trees, as a share. */
  freeSight?: (from: Vector3, to: Vector3) => number;
}

/** What keeps the camera from its place: raised by metres, closer by a share of the distance. */
type Detour = 'rise' | 'closer';

/**
 * Follows behind the rider. Only direction and slope are smoothed, not
 * position: smoothing position would make the rider drift about in the frame
 * whenever the speed changes.
 */
export class ChaseCamera {
  readonly camera = new PerspectiveCamera(VERTICAL_FOV, 1, 0.5, 12000);
  private heading = 0;
  private gradient = 0;
  private settled = false;
  private raised = 0;
  /** For the sake of the ground and of trees. */
  private readonly detour: Record<Detour, number> = { rise: 0, closer: 0 };
  private readonly position = new Vector3();
  private groundHeight: ChaseTarget['groundHeight'] = () => -Infinity;
  private freeSight: NonNullable<ChaseTarget['freeSight']> = () => 1;
  private readonly forward = new Vector3();
  private readonly pivot = new Vector3();
  private readonly look = new Vector3();

  resize(width: number, height: number): void {
    const aspect = width / height;
    const forWidth =
      2 * Math.atan(Math.tan(MathUtils.degToRad(MIN_HORIZONTAL_FOV) / 2) / aspect);
    this.camera.aspect = aspect;
    this.camera.fov = Math.min(Math.max(VERTICAL_FOV, MathUtils.radToDeg(forWidth)), 80);
    const { raised } = this;
    this.raise(0); // the shape of the window is part of it
    this.raise(raised);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Moves the whole picture up by a share of the window's height, for screens
   * that cover its lower part. What it is taken from stays the same.
   */
  raise(share: number): void {
    if (share === this.raised) return;
    this.raised = share;
    if (share === 0) this.camera.clearViewOffset();
    // Only the shares count: the window is 1 high here.
    else this.camera.setViewOffset(this.camera.aspect, 1, 0, share, this.camera.aspect, 1);
  }

  /** Jump to the target on the next update instead of easing there. */
  snap(): void {
    this.settled = false;
  }

  update({ dt, position, heading, gradient, placement = BEHIND_RIDER, groundHeight, freeSight = () => 1 }: ChaseTarget): void {
    const jump = !this.settled;
    if (jump) {
      this.heading = heading;
      this.gradient = gradient;
      this.settled = true;
    }
    this.heading += angleDelta(this.heading, heading) * (1 - Math.exp(-dt / HEADING_TAU));
    this.gradient += (gradient - this.gradient) * (1 - Math.exp(-dt / SLOPE_TAU));
    this.position.copy(position);
    this.groundHeight = groundHeight;
    this.freeSight = freeSight;
    this.place(placement, (what, needed) => {
      const { detour } = this;
      const [there, back] = what === 'rise' ? [RISE_TAU, SINK_TAU] : [APPROACH_TAU, RETREAT_TAU];
      const tau = needed > detour[what] ? there : back;
      detour[what] += (needed - detour[what]) * (jump ? 1 : 1 - Math.exp(-dt / tau));
      return detour[what];
    });
  }

  /**
   * Puts the camera behind the rider for one picture, without a trace in how
   * it follows. The returned function puts it back.
   */
  pose(): () => void {
    const position = this.camera.position.clone();
    const quaternion = this.camera.quaternion.clone();
    const { raised } = this;
    this.raise(0);
    this.place(BEHIND_RIDER, (_, needed) => needed);
    return () => {
      this.camera.position.copy(position);
      this.camera.quaternion.copy(quaternion);
      this.raise(raised);
    };
  }

  private place(
    { yaw, lift, distance: wish }: Readonly<Placement>,
    /** Says how much of a detour to make now, given how much is needed. */
    ease: (what: Detour, needed: number) => number,
  ): void {
    const { forward, pivot, look, groundHeight } = this;
    const eye = this.camera.position;
    const towards = this.heading + yaw;
    // Tilted with the road, as far as the camera looks along it.
    forward.set(Math.sin(towards), this.gradient * Math.cos(yaw), -Math.cos(towards));
    pivot.copy(this.position);
    pivot.y += PIVOT;
    eye.copy(pivot).addScaledVector(forward, -wish * Math.cos(lift));
    eye.y += wish * Math.sin(lift);
    const closer = ease('closer', 1 - this.freeSight(pivot, eye));
    const distance = Math.max(wish * (1 - closer), Math.min(wish, DISTANCE.min));
    const back = distance * Math.cos(lift);
    eye.copy(pivot).addScaledVector(forward, -back);
    eye.y += distance * Math.sin(lift);

    // The rider keeps their place in the picture, from wherever it is taken.
    const down = lift - belowMiddle(distance);
    look.copy(pivot).addScaledVector(forward, LOOK_AHEAD);
    look.y += distance * Math.sin(lift) - (back + LOOK_AHEAD) * Math.tan(down);

    const wanted = eye.y;
    const floor = groundHeight(eye.x, eye.z) + MIN_CLEARANCE;
    let clear = floor;
    for (const share of SIGHT_AT) {
      const x = pivot.x + (eye.x - pivot.x) * share;
      const z = pivot.z + (eye.z - pivot.z) * share;
      clear = Math.max(clear, pivot.y + (groundHeight(x, z) + SIGHT_CLEARANCE - pivot.y) / share);
    }
    const needed = Math.min(Math.max(clear - wanted, 0), MOST_RISE * distance);
    eye.y = Math.max(wanted + ease('rise', needed), floor);
    // From higher up, closer to the rider, or they would leave the picture.
    look.sub(pivot).multiplyScalar(distance / (distance + eye.y - wanted)).add(pivot);
    this.camera.lookAt(look);
  }
}

/** The angle from the middle of the picture down to the rider. */
function belowMiddle(distance: number): number {
  const close = MathUtils.clamp(
    (BEHIND_RIDER.distance - distance) / (BEHIND_RIDER.distance - DISTANCE.min), 0, 1,
  );
  return MathUtils.lerp(BELOW_MIDDLE, -ABOVE_MIDDLE_CLOSE, close);
}
