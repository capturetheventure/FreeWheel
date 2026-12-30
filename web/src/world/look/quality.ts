/** How much is drawn. Trees, shadows and the land are the same at every tier. */
export interface Tier {
  /** Width and height of the picture relative to the canvas. */
  scale: number;
  /** Samples along each ray through the lit air; 0 leaves the shafts out. */
  airSteps: number;
  /** Pixels of the picture per pixel of lit air, along each side. */
  airPixels: number;
  /** Share of all particles. */
  particles: number;
}

export const TIERS = {
  high: { scale: 1, airSteps: 14, airPixels: 3, particles: 1 },
  medium: { scale: 0.85, airSteps: 10, airPixels: 4, particles: 0.6 },
  low: { scale: 0.7, airSteps: 0, airPixels: 4, particles: 0.3 },
} as const satisfies Record<string, Tier>;

export type TierName = keyof typeof TIERS;

const ORDER: readonly TierName[] = ['high', 'medium', 'low'];

/** A 60 Hz display that keeps up shows a frame every 16.7 ms, one that doesn't every 33. */
const TOO_SLOW = 1 / 50;
/** Frames this much further apart than the display's own pace are slow on any display. */
const OFF_PACE = 1.25;
/** Frames judged together, and how many such groups in a row must be too slow. */
const GROUP = 90;
const PATIENCE = 2;
/** Below 30 fps a group is cut short: this many seconds and frames are enough. */
const GROUP_SECONDS = 3;
const FEWEST = 4;
/** Gaps from here on are a hidden tab or a page that is loading, not slow drawing. */
const PAUSE = 1;
/** No display is slower than this, in seconds per frame; a battery saver's 30 Hz is far off. */
const SLOWEST_DISPLAY = 1 / 20;
/** Less of a gain than this after going all the way down: quality wasn't the reason. */
const GAIN = 0.85;
/** Frames with nothing drawn that it takes to know the display's pace. */
const IDLE_FRAMES = 30;
/** Seconds without slow frames before a better tier is tried. */
const FIRST_WAIT = 60;
/** Each time that turns out badly, the next wait is this many times longer. */
const WAIT_GROWTH = 4;

/**
 * Chooses the tier by how the frames come. Down after about six seconds of
 * slow ones, however few those are. Up again after a minute of good ones: there is
 * no telling whether a better tier would keep up, only trying. A failed try costs
 * a few seconds, and they get rare quickly: at most four in a ride of over an hour.
 *
 * Frames can also be far apart because the display shows no more of them. That
 * is learned from frames without any drawing. If such a limit comes later, as
 * from a battery saver, it shows in that lower tiers don't help.
 */
export class QualityGovernor {
  tier: TierName = 'high';
  /** Seconds between two frames of this display; 0 as long as it isn't known. */
  private pace = 0;
  private times: number[] = [];
  /** What `times` add up to. */
  private seconds = 0;
  private idleTimes: number[] = [];
  private slowGroups = 0;
  private goodFor = 0;
  private wait = FIRST_WAIT;
  private triedUp = false;
  /** Where the current way down began. */
  private descent: { from: TierName; typical: number } | null = null;
  /** The first frames at a new tier have things to set up. */
  private settling = false;

  /** `dt` is the time since the last frame, in seconds, in which nothing was drawn. */
  idle(dt: number): void {
    if (dt <= 0 || dt >= PAUSE) return;
    this.idleTimes.push(dt);
    if (this.idleTimes.length < IDLE_FRAMES) return;
    // Work on the page delays some of them, but hardly all.
    const pace = quantile(this.idleTimes, 0.1);
    this.idleTimes = [];
    // Slower than any display: that was the work, and says nothing about this one.
    if (pace <= SLOWEST_DISPLAY) this.pace = pace;
  }

  /** The same for a frame that was drawn. True when the tier changed. */
  frame(dt: number): boolean {
    if (dt <= 0 || dt >= PAUSE) return false;
    this.times.push(dt);
    this.seconds += dt;
    const enough = this.seconds >= GROUP_SECONDS && this.times.length >= FEWEST;
    if (this.times.length < GROUP && !enough) return false;
    // The middle one, so that a few hitches don't count.
    const typical = quantile(this.times, 0.5);
    const { seconds } = this;
    this.times = [];
    this.seconds = 0;
    if (this.settling) {
      this.settling = false;
      return false;
    }
    if (this.pace > 0) this.pace = Math.min(this.pace, typical);
    if (typical <= Math.max(TOO_SLOW, this.pace * OFF_PACE)) return this.good(seconds);
    this.goodFor = 0;
    return ++this.slowGroups >= PATIENCE && this.slow(typical);
  }

  private good(seconds: number): boolean {
    this.slowGroups = 0;
    this.descent = null;
    this.goodFor += seconds;
    const better = ORDER[ORDER.indexOf(this.tier) - 1];
    if (!better || this.goodFor < this.wait) return false;
    this.triedUp = true;
    return this.change(better);
  }

  private slow(typical: number): boolean {
    const next = ORDER[ORDER.indexOf(this.tier) + 1];
    if (next) {
      if (this.triedUp) this.wait *= WAIT_GROWTH;
      this.triedUp = false;
      this.descent ??= { from: this.tier, typical };
      return this.change(next);
    }
    const { descent } = this;
    this.descent = null;
    // That slow it isn't the display, so the little that Low saves is worth having.
    if (!descent || typical > SLOWEST_DISPLAY || typical < descent.typical * GAIN) return false;
    // Nothing gained by drawing less: this is as fast as frames come here.
    this.pace = typical;
    return this.change(descent.from);
  }

  private change(tier: TierName): true {
    this.tier = tier;
    this.slowGroups = 0;
    this.goodFor = 0;
    this.settling = true;
    return true;
  }
}

function quantile(values: number[], share: number): number {
  return values.sort((a, b) => a - b)[Math.floor(values.length * share)]!;
}
