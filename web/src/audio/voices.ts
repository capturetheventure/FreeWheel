import { Dial } from './dial';
import type { RideSound } from './mapping';
import { DRIFT_RATE, noise, NOISE_RATE, SHIFT_RATE, SHIFTS, type NoiseName } from './noise';

/**
 * How loud each sound is at full volume, when `mapping.ts` says 1. The first
 * numbers to turn if one of them is too much.
 */
export const LOUDNESS = {
  wind: 0.33,
  /** The air rushing past, above the rumble. */
  rush: 0.3,
  tyres: 0.46,
  /** What chip seal adds to them. */
  chips: 0.5,
  grit: 0.22,
  chain: 0.25,
  freehub: 1.5,
  shift: 0.34,
};

/** All noise and slow movement there is, shared by everything that sounds. */
export interface Noises {
  /** Two sides that have nothing to do with each other. */
  pink: readonly [AudioBuffer, AudioBuffer];
  white: AudioBuffer;
  grit: AudioBuffer;
  drift: readonly [AudioBuffer, AudioBuffer];
  shifts: AudioBuffer[];
}

export function createNoises(ctx: BaseAudioContext): Noises {
  const buffer = (name: NoiseName, rate = NOISE_RATE) => {
    const samples = noise(name);
    const made = ctx.createBuffer(1, samples.length, rate);
    made.copyToChannel(samples, 0);
    return made;
  };
  return {
    pink: [buffer('pinkLeft'), buffer('pinkRight')],
    white: buffer('white'),
    grit: buffer('grit'),
    drift: [buffer('driftLeft', DRIFT_RATE), buffer('driftRight', DRIFT_RATE)],
    shifts: Array.from({ length: SHIFTS }, (_, i) => buffer(`shift${i}`, SHIFT_RATE)),
  };
}

/** Plays a buffer round and round, from somewhere in it. */
export function loop(ctx: BaseAudioContext, buffer: AudioBuffer, from = 0, rate = 1): AudioBufferSourceNode {
  const source = new AudioBufferSourceNode(ctx, { buffer, loop: true, playbackRate: rate });
  source.start(0, from * buffer.duration);
  return source;
}

/** Without a bump at the edge. */
const FLAT_DB = -3;

/** The bike and the air around it: everything that follows the ride from moment to moment. */
export class RideVoices {
  private readonly dials: Record<keyof RideSound, Dial[]>;
  private lastShift = -1;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly out: AudioNode,
    private readonly noises: Noises,
  ) {
    const wind = this.wind();
    const tyres = this.tyres();
    const chain = this.chain();
    const freehub = this.freehub();
    this.dials = { ...wind, ...tyres, ...chain, ...freehub };
  }

  /** Call as often as there is something new; it takes care of the way there. */
  follow(sound: RideSound, at: number): void {
    for (const key in this.dials) {
      const name = key as keyof RideSound;
      for (const dial of this.dials[name]) dial.turn(sound[name], at);
    }
  }

  shift(at: number): void {
    // Any but the last one.
    const pick = Math.floor(Math.random() * (SHIFTS - 1));
    this.lastShift = pick >= this.lastShift && this.lastShift >= 0 ? pick + 1 : pick;
    const source = new AudioBufferSourceNode(this.ctx, { buffer: this.noises.shifts[this.lastShift]! });
    source.connect(this.gain(LOUDNESS.shift)).connect(this.out);
    source.start(at);
  }

  private gain(gain: number): GainNode {
    return new GainNode(this.ctx, { gain });
  }

  private filter(type: BiquadFilterType, frequency: number, Q: number): BiquadFilterNode {
    return new BiquadFilterNode(this.ctx, { type, frequency, Q });
  }

  /**
   * What is heard is the turbulence at the ears: a rumble that opens up with
   * speed, never steady, and different on either side.
   */
  private wind() {
    const { ctx, noises } = this;
    const level = this.gain(0);
    level.connect(this.out);
    const dials = { wind: [new Dial(level.gain, 0.35)], windCutoff: [] as Dial[], windUnrest: [] as Dial[] };
    for (const side of [0, 1] as const) {
      const noise = loop(ctx, noises.pink[side]);
      // Twice, to fall off as steeply as real wind.
      const rumble = this.filter('lowpass', 220, FLAT_DB);
      const steeper = this.filter('lowpass', 440, FLAT_DB);
      const rush = this.filter('bandpass', 700, 0.5);
      const gusts = this.gain(1);
      const mix = this.gain(LOUDNESS.wind);
      noise.connect(this.filter('highpass', 70, FLAT_DB)).connect(rumble).connect(steeper).connect(mix);
      // Without hiss: that is what makes noise sound like noise.
      const soft = this.filter('lowpass', 1500, FLAT_DB);
      noise.connect(rush).connect(soft).connect(this.gain(LOUDNESS.rush)).connect(mix);
      mix.connect(gusts).connect(new StereoPannerNode(ctx, { pan: side === 0 ? -0.75 : 0.75 })).connect(level);

      const slow = loop(ctx, noises.drift[side], 0.3);
      const flutter = loop(ctx, noises.drift[1 - side]!, 0.6, 3.7);
      const slowDepth = this.gain(0.25);
      const flutterDepth = this.gain(0.15);
      slow.connect(slowDepth).connect(gusts.gain);
      flutter.connect(flutterDepth).connect(gusts.gain);
      // A gust isn't only louder, it is brighter: up to an octave.
      const brighter = this.gain(700);
      slow.connect(brighter);
      for (const { detune } of [rumble, steeper, rush, soft]) brighter.connect(detune);

      dials.windCutoff.push(
        new Dial(rumble.frequency, 0.35),
        new Scaled(steeper.frequency, 0.35, 2),
        new Scaled(rush.frequency, 0.35, 2.4),
        new Scaled(soft.frequency, 0.35, 4),
      );
      dials.windUnrest.push(new Scaled(slowDepth.gain, 0.5, 1.3), new Scaled(flutterDepth.gain, 0.5, 0.9));
    }
    return dials;
  }

  /** The hum of rubber on asphalt, and the grit that it picks up. */
  private tyres() {
    const { ctx, noises } = this;
    const level = this.gain(0);
    level.connect(this.out);
    const hum = this.filter('bandpass', 260, 0.7);
    const surface = this.gain(1); // no road is the same for long
    loop(ctx, noises.pink[0], 0.5).connect(hum)
      .connect(this.filter('lowpass', 2400, FLAT_DB))
      .connect(surface)
      .connect(this.gain(LOUDNESS.tyres))
      .connect(level);
    loop(ctx, noises.drift[0], 0.1, 1.9).connect(this.gain(0.35)).connect(surface.gain);
    // Of the other side, or it would only be more of the hum.
    const chips = this.gain(0);
    const coarse = this.filter('bandpass', 620, 0.9);
    loop(ctx, noises.pink[1], 0.6).connect(coarse)
      .connect(this.filter('lowpass', 3000, FLAT_DB))
      .connect(this.gain(LOUDNESS.chips))
      .connect(chips)
      .connect(level);
    const stones = loop(ctx, noises.grit);
    stones
      .connect(this.filter('bandpass', 2600, 0.6))
      .connect(this.filter('lowpass', 6000, FLAT_DB))
      .connect(this.gain(LOUDNESS.grit))
      .connect(level);
    return {
      tyres: [new Dial(level.gain, 0.2)],
      tyreTone: [new Dial(hum.frequency, 0.2)],
      chips: [new Dial(chips.gain, 0.3)],
      chipsTone: [new Dial(coarse.frequency, 0.2)],
      gritRate: [new Dial(stones.playbackRate, 0.2)],
    };
  }

  /** Metal sliding over metal, link by link, a little louder in every stroke. */
  private chain() {
    const { ctx, noises } = this;
    const level = this.gain(0);
    const whir = this.filter('bandpass', 1900, 1.1);
    const oiled = this.filter('lowpass', 5000, FLAT_DB);
    const links = this.gain(0.65);
    const strokes = this.gain(1);
    loop(ctx, noises.white, 0.4)
      .connect(whir)
      .connect(oiled)
      .connect(links)
      .connect(strokes)
      .connect(this.gain(LOUDNESS.chain))
      .connect(level)
      .connect(this.out);
    const link = new OscillatorNode(ctx, { type: 'triangle', frequency: 10 });
    link.connect(this.gain(0.35)).connect(links.gain);
    // Links aren't cut as evenly as an oscillator turns.
    loop(ctx, noises.drift[1], 0.2, 9).connect(this.gain(120)).connect(link.detune);
    link.start();
    const stroke = new OscillatorNode(ctx, { frequency: 0.3 });
    const depth = this.gain(0);
    stroke.connect(depth).connect(strokes.gain);
    stroke.start();
    return {
      chain: [new Dial(level.gain, 0.12)],
      linkHz: [new Dial(link.frequency, 0.15)],
      chainTone: [new Dial(whir.frequency, 0.2)],
      strokeHz: [new Dial(stroke.frequency, 0.15)],
      strokes: [new Dial(depth.gain, 0.2)],
    };
  }

  /**
   * Pawls dropping into a ratchet. Every fall of a sawtooth opens a gate for
   * three milliseconds, however fast they follow each other; behind it is
   * noise, so each tick is another one; and metal rings with it.
   */
  private freehub() {
    const { ctx, noises } = this;
    const level = this.gain(0);
    level.connect(this.filter('lowpass', 7000, FLAT_DB)).connect(this.out); // it is behind the rider
    const pawls = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 3 });
    loop(ctx, noises.drift[1], 0.7, 11).connect(this.gain(60)).connect(pawls.detune);
    const gate = this.gain(0);
    pawls
      .connect(this.gain(0.5))
      .connect(this.filter('highpass', 53, -6)) // only the falls are left, each three milliseconds long
      .connect(new WaveShaperNode(ctx, { curve: ONLY_FALLS }))
      .connect(gate.gain);
    pawls.start();
    loop(ctx, noises.white).connect(gate);
    for (const [hz, q, loud] of [[1250, 2, 0.35], [2700, 5, 1], [4300, 7, 0.7], [6400, 5, 0.3]] as const) {
      gate.connect(this.filter('bandpass', hz, q)).connect(this.gain(loud * LOUDNESS.freehub)).connect(level);
    }
    return { freehub: [new Dial(level.gain, 0.05)], tickHz: [new Dial(pawls.frequency, 0.12)] };
  }
}

/** Follows a value at a fixed ratio. */
class Scaled extends Dial {
  constructor(param: AudioParam, tau: number, private readonly ratio: number) {
    super(param, tau);
  }

  override turn(value: number, at: number, tau?: number): void {
    super.turn(value * this.ratio, at, tau);
  }
}

const ONLY_FALLS = Float32Array.from({ length: 257 }, (_, i) => Math.max(-(i / 128 - 1) - 0.06, 0));
