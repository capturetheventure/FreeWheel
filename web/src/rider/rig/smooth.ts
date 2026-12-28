/** Fraction of the remaining gap an exponential with time constant `tau` closes in `dt`. */
export function ease(dt: number, tau: number): number {
  return 1 - Math.exp(-dt / tau);
}

/**
 * A value that follows a target without corners: like a critically damped
 * spring, it starts and stops gently and never overshoots a steady target.
 * Stable for any frame time.
 */
export class Follower {
  velocity = 0;
  constructor(
    public value: number,
    /** Roughly the time to get most of the way there, in seconds. */
    private readonly time: number,
  ) {}

  update(target: number, dt: number): number {
    const omega = 2 / this.time;
    const decay = Math.exp(-omega * dt);
    const gap = this.value - target;
    const pull = this.velocity + omega * gap;
    this.value = target + (gap + pull * dt) * decay;
    this.velocity = (this.velocity - omega * pull * dt) * decay;
    return this.value;
  }
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(Math.max(x, lo), hi);
}
