import type { Abilities } from './mockDevices';
import type { TrainerState } from './protocol';

/** The bridge's default gears. */
// prettier-ignore
const RATIOS = [
  0.75, 0.87, 0.99, 1.11, 1.23, 1.38, 1.53, 1.68, 1.86, 2.04, 2.22, 2.4,
  2.61, 2.82, 3.03, 3.24, 3.49, 3.74, 3.99, 4.24, 4.54, 4.84, 5.14, 5.49,
];
const NEUTRAL = 2.4;
const ERG_STEP_W = 5;
const MIN_W = 50;
const MAX_W = 600;
/** How long the trainer takes to answer an ERG target. */
const ANSWER_S = 0.25;

/** A trainer that takes orders, as the bridge would report it. Time passes only in `step`. */
export class MockTrainer {
  private gear = RATIOS.indexOf(NEUTRAL) + 1;
  private ergWatts: number | null = null;
  /** The target of a workout. It goes first. */
  workoutWatts: number | null = null;
  private request: { watts: number; wait: number } | null = null;
  private reported = '';
  /** Of the trainer that is connected. */
  abilities: Abilities | null = null;

  /** What the rider feels. */
  get target(): number | null {
    return this.held === null ? null : limited(this.held);
  }

  private get held(): number | null {
    return this.workoutWatts ?? this.ergWatts;
  }

  get gearFactor(): number {
    return RATIOS[this.gear - 1]! / NEUTRAL;
  }

  /** Every ride starts in the neutral gear. */
  startRide(): void {
    this.gear = RATIOS.indexOf(NEUTRAL) + 1;
  }

  followRoad(): void {
    this.ergWatts = null;
    this.request = null;
  }

  hold(watts: number): void {
    this.request = { watts, wait: ANSWER_S };
  }

  /** Returns false if it takes a trainer and there is none. */
  shift(steps: number, controllable: boolean): boolean {
    const watts = this.request?.watts ?? this.ergWatts;
    if (watts === null) {
      this.gear = Math.min(Math.max(this.gear + steps, 1), RATIOS.length);
      return true;
    }
    if (controllable) this.hold(limited(limited(watts) + steps * ERG_STEP_W));
    return controllable;
  }

  step(dt: number): void {
    if (!this.request) return;
    this.request.wait -= dt;
    if (this.request.wait > 0) return;
    this.ergWatts = this.request.watts;
    this.request = null;
  }

  /** The state, if it changed since the last call. */
  takeChange(controllable: boolean): TrainerState | null {
    const state = this.snapshot(controllable);
    const text = JSON.stringify(state);
    if (text === this.reported) return null;
    this.reported = text;
    return state;
  }

  snapshot(controllable: boolean): TrainerState {
    return {
      controllable,
      mode: this.held === null ? 'sim' : 'erg',
      erg_watts: this.held,
      erg_applied_watts: this.target,
      erg_min_watts: MIN_W,
      erg_max_watts: MAX_W,
      gear: this.gear,
      gear_count: RATIOS.length,
      gear_ratio: RATIOS[this.gear - 1]!,
      model: controllable ? 'Mock trainer' : null,
      firmware: controllable ? '1.0' : null,
      ...(this.abilities ?? { control: 'none', road: null, holds_power: null, problem: null }),
    };
  }
}

const limited = (watts: number): number => Math.min(Math.max(watts, MIN_W), MAX_W);
