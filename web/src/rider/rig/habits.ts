import type { PoseInput } from './pose';
import { Follower } from './smooth';

/**
 * What riders do now and then that has nothing to do with the pedals: shifting
 * on the saddle, another hold on the bar, loosening the shoulders, shaking out
 * a hand, a look back, a stretch while the bike rolls. Seldom, one at a time,
 * and never in the same order twice.
 */
export type Habit =
  | 'resettle' | 'shoulders' | 'shakeLeft' | 'shakeRight' | 'lookBack' | 'stretch'
  | 'toTops' | 'toDrops' | 'toHoods';

/** What the ride leaves room for. */
export interface Occasion {
  /** Seated, moving and with nothing sudden going on. */
  quiet: boolean;
  /** Feet still, bike rolling. */
  coasting: boolean;
  /** Fast downhill. */
  descending: boolean;
  /** The road goes straight on, so eyes and a hand can be spared. */
  straight: boolean;
  speedMps: number;
  gradient: number;
  /** Power relative to what the rider can hold for an hour. */
  strain: number;
}

/** Where every part is heading. The followers below take it there without a jerk. */
interface Aims {
  topsL: number; topsR: number; dropsL: number; dropsR: number; offL: number; offR: number;
  sitUp: number; arch: number; shrug: number; drawBack: number;
  look: number; saddleX: number; saddleZ: number; lift: number;
}

/** Roughly how long each takes to get most of the way, in seconds. */
const TIMES: Record<keyof Aims, number> = {
  topsL: 0.75, topsR: 0.75, dropsL: 0.85, dropsR: 0.85, offL: 0.8, offR: 0.8,
  sitUp: 1.1, arch: 1.2, shrug: 0.75, drawBack: 0.8,
  look: 0.6, saddleX: 0.8, saddleZ: 0.8, lift: 0.5,
};
const PARTS = Object.keys(TIMES) as (keyof Aims)[];

/** How long each lasts, until everything is on its way back. */
const LASTS: Record<Habit, number> = {
  resettle: 1.4, shoulders: 6.2, shakeLeft: 3.4, shakeRight: 3.4, lookBack: 2.6, stretch: 5.5,
  toTops: 2.6, toDrops: 2.6, toHoods: 2.6,
};
/** The time between the end of one and the start of the next. */
const PAUSE = { min: 20, max: 65 };
/** How long another hold on the bar is kept. */
const HOLD = { min: 35, max: 110 };
const COASTING_BEFORE_STRETCH_S = 1.6;
const STRETCH_AGAIN_S = 45;
/** The wrist flicks at this rate, radians per second, and this far. */
const FLICK_RATE = 24;
const FLICK = 0.42;

export class Habits {
  /** What is being done, if anything, and for how long. */
  doing: Habit | null = null;
  private since = 0;
  private wait: number;
  private grip: 'hoods' | 'tops' | 'drops' = 'hoods';
  private gripFor = 0;
  private coastingFor = 0;
  private sinceStretch = STRETCH_AGAIN_S;
  private side: 1 | -1 = 1;
  private seat = { x: 0, z: 0 };
  private last: Habit | null = null;
  private flickTurn = 0;
  private readonly aims = Object.fromEntries(PARTS.map((part) => [part, 0])) as unknown as Aims;
  private readonly parts = Object.fromEntries(
    PARTS.map((part) => [part, new Follower(0, TIMES[part])]),
  ) as Record<keyof Aims, Follower>;
  private state: number;

  constructor(seed = 0) {
    this.state = (Math.imul(Math.round(seed * 1000) + 77, 2654435761) ^ 0x5bd1e995) >>> 0;
    this.wait = this.between(8, 30);
  }

  /** Both hands on the hoods, ready to pull. */
  get onHoods(): boolean {
    const { topsL, topsR, dropsL, dropsR, offL, offR } = this.parts;
    return (
      topsL.value + topsR.value + dropsL.value + dropsR.value + offL.value + offR.value < 0.25
    );
  }
  /** Forward (1) or back (-1) on the saddle. */
  get saddleZ(): number {
    return this.parts.saddleZ.value;
  }
  /** Head turned to the right to look back, radians. */
  get look(): number {
    return this.parts.look.value;
  }

  /** Starts one at once, whatever else is going on. */
  perform(habit: Habit): void {
    this.doing = habit;
    this.since = 0;
    this.side = this.random() < 0.5 ? -1 : 1;
    if (habit === 'resettle') {
      this.seat.x = this.between(0.003, 0.011) * (this.seat.x > 0 ? -1 : 1);
      this.seat.z = this.between(-0.45, 0.45);
    }
    if (habit === 'toTops' || habit === 'toDrops' || habit === 'toHoods') {
      // From one end of the bar to the other goes by way of the hoods.
      const to = habit === 'toTops' ? 'tops' : habit === 'toDrops' ? 'drops' : 'hoods';
      this.grip = to;
      this.gripFor = to === 'hoods' ? 0 : this.between(HOLD.min, HOLD.max);
    }
  }

  /** `needHoods` ends whatever is going on: the rider wants to get up, or to push. */
  update(dt: number, occasion: Occasion, needHoods: boolean, out: PoseInput): void {
    this.since += dt;
    this.sinceStretch += dt;
    this.coastingFor = occasion.coasting ? this.coastingFor + dt : 0;
    if (this.grip !== 'hoods') this.gripFor -= dt;
    if (this.doing && this.since > LASTS[this.doing]) this.finish();
    if (this.doing === 'stretch' && !occasion.coasting) this.finish();
    if (needHoods) {
      if (this.grip !== 'hoods') this.perform('toHoods');
      else if (this.doing && this.doing !== 'toHoods') this.finish();
    } else if (!this.doing) {
      this.wait -= dt;
      const next = this.choose(occasion);
      if (next) this.perform(next);
    }

    this.aim();
    const { aims, parts } = this;
    for (const part of PARTS) parts[part].update(aims[part], dt);
    this.flickTurn = (this.flickTurn + dt * FLICK_RATE) % (2 * Math.PI);
    const flick = Math.sin(this.flickTurn) * FLICK;

    out.gripL.tops = parts.topsL.value;
    out.gripL.drops = parts.dropsL.value;
    out.gripL.off = parts.offL.value;
    out.gripL.flick = flick;
    out.gripR.tops = parts.topsR.value;
    out.gripR.drops = parts.dropsR.value;
    out.gripR.off = parts.offR.value;
    out.gripR.flick = flick;
    out.sitUp = parts.sitUp.value;
    out.arch = parts.arch.value;
    out.shrug = parts.shrug.value;
    out.drawBack = parts.drawBack.value;
    out.saddleX = parts.saddleX.value;
    out.lift = parts.lift.value;
  }

  private finish(): void {
    if (this.doing === 'stretch') this.sinceStretch = 0;
    this.last = this.doing;
    this.doing = null;
    this.wait = this.between(PAUSE.min, PAUSE.max);
  }

  private choose(o: Occasion): Habit | null {
    // Some things don't wait for their turn.
    if (this.grip === 'tops' && o.descending) return 'toHoods';
    if (this.grip === 'drops' && o.gradient > 0.03) return 'toHoods';
    if (this.grip !== 'hoods' && this.gripFor <= 0) return 'toHoods';
    if (
      this.coastingFor > COASTING_BEFORE_STRETCH_S && this.sinceStretch > STRETCH_AGAIN_S &&
      o.quiet && o.straight && !o.descending && this.grip !== 'drops'
    ) return 'stretch';
    if (this.wait > 0 || !o.quiet) return null;

    const easy = o.strain < 1.05 && !o.descending;
    const spare = easy && o.straight && this.grip !== 'drops';
    const hoods = this.grip === 'hoods';
    let left = this.random() * 10;
    const fits = (habit: Habit, weight: number, possible: boolean): boolean => {
      if (!possible || habit === this.last) return false;
      left -= weight;
      return left < 0;
    };
    if (fits('resettle', 3, !o.coasting)) return 'resettle';
    if (fits('toTops', 2, hoods && easy && o.speedMps < 10)) return 'toTops';
    if (fits('toDrops', 1.5, hoods && o.speedMps > 7 && o.gradient < 0.01)) return 'toDrops';
    if (fits('shoulders', 1.5, spare)) return 'shoulders';
    if (fits('shakeLeft', 0.7, spare && hoods)) return 'shakeLeft';
    if (fits('shakeRight', 0.7, spare && hoods)) return 'shakeRight';
    if (fits('lookBack', 1.2, spare)) return 'lookBack';
    // Nothing this time.
    this.wait = this.between(4, 12);
    return null;
  }

  private aim(): void {
    const { aims, doing, since: t, grip } = this;
    const during = (from: number, to: number) => (t >= from && t < to ? 1 : 0);
    // One hand moves first, the other follows once it has hold.
    const first = doing?.startsWith('to') && t < 1.15;
    if (!first || this.side > 0) {
      aims.topsR = grip === 'tops' ? 1 : 0;
      aims.dropsR = grip === 'drops' ? 1 : 0;
    }
    if (!first || this.side < 0) {
      aims.topsL = grip === 'tops' ? 1 : 0;
      aims.dropsL = grip === 'drops' ? 1 : 0;
    }
    aims.saddleX = this.seat.x;
    aims.saddleZ = this.seat.z;
    aims.offL = doing === 'shakeLeft' ? during(0, 2.5) : 0;
    aims.offR = doing === 'shakeRight' ? during(0, 2.5) : 0;
    aims.sitUp = aims.arch = aims.shrug = aims.drawBack = aims.look = aims.lift = 0;
    switch (doing) {
      case 'resettle':
        aims.lift = during(0, 0.6);
        break;
      case 'shoulders':
        // Up tall, then round twice: up, back, down.
        aims.sitUp = during(0, 5.4);
        aims.arch = -0.7 * during(0.4, 5);
        aims.shrug = during(0.9, 1.7) + during(2.9, 3.7);
        aims.drawBack = during(1.3, 2.4) + during(3.3, 4.6) - 0.6 * during(2.4, 2.9);
        break;
      case 'shakeLeft':
      case 'shakeRight':
        aims.sitUp = 0.5 * during(0, 2.8);
        break;
      case 'lookBack':
        aims.look = this.side * 1.05 * during(0.15, 1.45);
        aims.sitUp = 0.4 * during(0, 1.7);
        break;
      case 'stretch':
        // Off the saddle, the back rounded and then hollow.
        aims.lift = 2.2 * during(0.2, 4.6);
        aims.sitUp = during(1.6, 4.8);
        aims.arch = 1.6 * during(0.2, 1.8) - 1.3 * during(2.2, 4.8);
        aims.drawBack = during(2.2, 4.6);
        break;
    }
  }

  private between(lo: number, hi: number): number {
    return lo + (hi - lo) * this.random();
  }

  private random(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    // The low bits of such a generator repeat soon.
    return (this.state >>> 8) / 16777216;
  }
}
