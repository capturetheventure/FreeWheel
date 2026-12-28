import type { TelemetryState } from '../net/protocol';

/** What cyclists' computers do: a new figure once a second, power as the average of three. */
export const HOLD_MS = 1000;
export const AVERAGE_MS = 3000;

type Figures = Pick<
  TelemetryState,
  'power_w' | 'cadence_rpm' | 'speed_mps' | 'hr_bpm' | 'gradient_pct'
>;

/**
 * The figures of a ride at a rate they can be read at. Sensors report up to
 * four times a second and never the same twice.
 *
 * For the screens only: whatever moves, sounds, is recorded or drives the
 * trainer goes by the telemetry itself.
 */
export class CalmFigures {
  private recent: { at: number; watts: number; rpm: number }[] = [];
  private held: Figures | null = null;
  private heldAt = 0;
  private context = '';

  /** Takes every telemetry message, and returns it with the figures to show. */
  next(telemetry: TelemetryState): TelemetryState {
    const at = telemetry.timestamp_ms;
    const { session_state, ride_id, route_position_m } = telemetry;
    // A pause, a new ride or another road: at once, and nothing of before.
    const context = `${session_state} ${ride_id} ${route_position_m === null}`;
    const age = at - (this.recent.at(-1)?.at ?? at);
    const restart = context !== this.context || age < 0 || age > AVERAGE_MS;
    if (restart) this.recent = [];
    this.context = context;

    this.recent.push({ at, watts: telemetry.power_w, rpm: telemetry.cadence_rpm });
    this.recent = this.recent.filter((sample) => at - sample.at < AVERAGE_MS);
    if (restart || !this.held || at - this.heldAt >= HOLD_MS) {
      this.held = this.figures(telemetry);
      this.heldAt = at;
    }
    // In a free ride the gradient is the rider's own setting: they see each press.
    const { gradient_pct } = route_position_m === null ? telemetry : this.held;
    return { ...telemetry, ...this.held, gradient_pct };
  }

  private figures({ cadence_rpm, speed_mps, hr_bpm, gradient_pct }: TelemetryState): Figures {
    const mean = (of: 'watts' | 'rpm') =>
      this.recent.reduce((sum, sample) => sum + sample[of], 0) / this.recent.length;
    return {
      power_w: mean('watts'),
      // Legs that have stopped have stopped.
      cadence_rpm: cadence_rpm === 0 ? 0 : mean('rpm'),
      speed_mps,
      hr_bpm,
      gradient_pct,
    };
  }
}
