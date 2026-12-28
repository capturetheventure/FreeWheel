/** Teeth of the chainrings and sprockets the bike is drawn with. */
export const CHAINRINGS = [34, 50] as const;
export const SPROCKETS = [11, 12, 13, 14, 15, 17, 19, 21, 24, 28, 34] as const;
export const JOCKEY_TEETH = 11;

export interface Gear {
  ring: number;
  cog: number;
  /** Turns of the wheel for one turn of the cranks. */
  ratio: number;
}

const gear = (ring: number, cog: number): Gear => ({ ring, cog, ratio: ring / cog });

/** The gears a rider would use, easiest first: small ring up to the 15, then the big one. */
export const GEARS: readonly Gear[] = [
  ...[34, 28, 24, 21, 19, 17, 15].map((cog) => gear(34, cog)),
  ...[19, 17, 15, 14, 13, 12, 11].map((cog) => gear(50, cog)),
];

/** Below these there is no telling which gear the bike is in. Radians per second. */
const MIN_CRANK_SPEED = 3;
const MIN_WHEEL_SPEED = 1;
/** Another gear must fit better for this long before the chain moves. */
const SHIFT_AFTER_S = 0.6;
/** And better by this much, as a share of the ratio, so that it doesn't hunt. */
const SHIFT_MARGIN = 0.02;

/**
 * Finds the gear in which cadence and speed belong together. Telemetry doesn't
 * say, and with virtual gears the ratio can be anything, so this is the closest
 * one the bike has.
 */
export class GearChoice {
  /** Index into `GEARS`. */
  index = GEARS.findIndex(({ ring, cog }) => ring === 50 && cog === 17);
  private waited = 0;

  get gear(): Gear {
    return GEARS[this.index]!;
  }

  update(crankSpeed: number, wheelSpeed: number, dt: number): void {
    if (crankSpeed < MIN_CRANK_SPEED || wheelSpeed < MIN_WHEEL_SPEED) {
      this.waited = 0;
      return;
    }
    const wanted = Math.log(wheelSpeed / crankSpeed);
    const miss = (index: number) => Math.abs(Math.log(GEARS[index]!.ratio) - wanted);
    let best = this.index;
    for (let i = 0; i < GEARS.length; i++) if (miss(i) < miss(best)) best = i;
    if (miss(best) > miss(this.index) - SHIFT_MARGIN) {
      this.waited = 0;
      return;
    }
    this.waited += dt;
    if (this.waited < SHIFT_AFTER_S) return;
    this.index = best;
    this.waited = 0;
  }
}
