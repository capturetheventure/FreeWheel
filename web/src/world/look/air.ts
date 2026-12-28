import { Vector3, type Node } from 'three/webgpu';
import { exp, float, max, select, uniform } from 'three/tsl';
import type { Route } from '../../route/route';
import type { Air } from './looks';

type Float = Node<'float'>;

/** Mist lying in the valleys, thinning out with height. Set once per world. */
export class Mist {
  private readonly density;
  private readonly height;
  private readonly floor;

  constructor(route: Route, air: Air) {
    this.density = uniform(air.mist);
    this.height = uniform(air.mistHeight);
    this.floor = uniform(lowestPoint(route));
  }

  /** Share of light scattered per metre at an elevation. */
  at(elevation: Float): Float {
    return this.density.mul(exp(this.above(elevation).negate())) as unknown as Float;
  }

  /**
   * What `at` adds up to along a straight line, with its two ends' elevations.
   * Exact, as long as the line stays above the floor.
   */
  along(from: Float, to: Float, distance: Float): Float {
    const a = this.above(from).toVar();
    const climb = this.above(to).sub(a).toVar();
    // (1 - e^-x) / x, which is 1 - x/2 for lines that are almost level.
    const level = climb.abs().lessThan(0.01);
    const divisor = select(level, float(1), climb);
    const average = select(level, float(1).sub(climb.mul(0.5)), exp(climb.negate()).oneMinus().div(divisor));
    return this.density.mul(exp(a.negate())).mul(average).mul(distance) as unknown as Float;
  }

  /** Heights above the floor, in units that thin the mist to 1/e. Even below the floor. */
  private above(elevation: Float): Float {
    return max(elevation.sub(this.floor).div(this.height), 0) as unknown as Float;
  }
}

export function lowestPoint(route: Route): number {
  let lowest = Infinity;
  for (let d = 0; d <= route.length; d += 20) lowest = Math.min(lowest, route.sample(d).elevation);
  // Fields beside the road often lie a little lower.
  return lowest - 5;
}

/** What volumetric effects need to know about the sun. */
export interface Sunlight {
  toSun: Vector3;
  /** Linear light, as strong as the directional light. */
  color: { r: number; g: number; b: number };
  strength: number;
  /** Share of sunlight reaching a point in the air, or null before the first frame. */
  reaching(position: Node<'vec3'>): Float;
  ready(): boolean;
}
