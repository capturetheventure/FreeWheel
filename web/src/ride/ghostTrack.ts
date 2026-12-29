import type { GhostTrackData } from '../net/protocol';

/** Where the ghost is at some moment, and how it is doing. */
export interface GhostMoment {
  /** Metres since the start of its ride. */
  distance: number;
  speed: number;
  cadence: number;
  power: number;
}

/** After its last second the ghost rolls on for a moment, seconds. */
const ROLL_OUT_S = 2;

/** An earlier ride, by riding time. Between its seconds it moves smoothly and never back. */
export class GhostTrack {
  /** When its ride ended, or it got to the end of the road. */
  readonly endS: number;
  readonly endM: number;
  private readonly distances: readonly number[];
  private readonly speeds: Float64Array;

  /** `limitM`: how far the road goes, if it isn't a loop. */
  constructor(
    private readonly data: Pick<GhostTrackData, 'distance_m' | 'cadence_rpm' | 'power_w'>,
    private readonly limitM = Infinity,
  ) {
    const d = (this.distances = data.distance_m);
    const last = d.length - 1;
    this.endM = Math.min(d[last] ?? 0, limitM);
    this.endS = this.timeAt(this.endM) ?? 0;
    // The harmonic mean of the two seconds it is between: smooth, without overshooting.
    this.speeds = Float64Array.from(d, (_, i) => {
      const before = i > 0 ? d[i]! - d[i - 1]! : 0;
      const after = i < last ? d[i + 1]! - d[i]! : before;
      return before > 0 && after > 0 ? (2 * before * after) / (before + after) : 0;
    });
  }

  at(elapsedS: number): GhostMoment {
    const { distances: d, speeds, data } = this;
    const t = Math.max(0, Math.min(elapsedS, this.endS));
    const i = Math.min(Math.floor(t), Math.max(0, d.length - 2));
    const u = t - i;
    const [a, b] = [d[i] ?? 0, d[i + 1] ?? d[i] ?? 0];
    const [va, vb] = [speeds[i] ?? 0, speeds[i + 1] ?? 0];
    const w = 1 - u;
    const distance = a * (1 + 2 * u) * w * w + b * (3 - 2 * u) * u * u + va * u * w * w - vb * u * u * w;
    const speed = 6 * (b - a) * u * w + va * w * (1 - 3 * u) + vb * u * (3 * u - 2);
    const over = elapsedS - this.endS;
    if (over > 0) {
      const rest = Math.exp(-over / ROLL_OUT_S);
      const rolled = distance + speed * ROLL_OUT_S * (1 - rest);
      const stopped = rolled >= this.limitM;
      return { distance: Math.min(rolled, this.limitM), speed: stopped ? 0 : speed * rest, cadence: 0, power: 0 };
    }
    const between = (of: readonly number[]) => (of[i] ?? 0) * w + (of[i + 1] ?? of[i] ?? 0) * u;
    return { distance, speed, cadence: between(data.cadence_rpm), power: between(data.power_w) };
  }

  /** When it first got there. `null`: it never did. */
  timeAt(distanceM: number): number | null {
    const { distances: d } = this;
    if (distanceM <= (d[0] ?? 0)) return 0;
    if (!(distanceM <= (d.at(-1) ?? 0))) return null;
    let [low, high] = [0, d.length - 1]; // it is after `low`, and at `high` or before
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (d[middle]! < distanceM) low = middle;
      else high = middle;
    }
    return low + (distanceM - d[low]!) / (d[high]! - d[low]!);
  }
}
