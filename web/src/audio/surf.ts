import type { Shoreline } from '../world/shoreline';
import { Dial } from './dial';
import { loop, type Noises } from './voices';
import { seaSound, untilNextWave, waveOf, type Turn, type Wave } from './waves';

/** At full volume, on a day near a beach. The first numbers to turn if the sea is too much, or too little. */
export const SURF_LOUDNESS = { body: 0.16, foam: 0.05, murmur: 0.07 };

/** Waves are arranged this far ahead, seconds. */
const LEAD = 0.15;

export interface Swell {
  level: number;
  /** Average seconds between two waves. */
  every: number;
}

/** The sea beside the road: one wave after another, each its own, and the murmur of the rest of the coast. */
export class Surf {
  /** What never stops by itself. */
  readonly sources: AudioScheduledSourceNode[] = [];
  private readonly waves: BiquadFilterNode;
  private readonly dials: { breakers: Dial; cutoff: Dial; murmur: Dial; side: Dial };
  private rocky = 0.5;
  private due: number;

  constructor(
    private readonly ctx: BaseAudioContext,
    out: AudioNode,
    private readonly noises: Noises,
    private readonly swell: Swell,
    private readonly random: () => number,
    shoreline: Shoreline | undefined,
  ) {
    const now = seaSound(shoreline);
    const place = new StereoPannerNode(ctx, { pan: now.side });
    place.connect(new GainNode(ctx, { gain: swell.level })).connect(out);
    const breakers = new GainNode(ctx, { gain: now.breakers });
    this.waves = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: now.breakersCutoff, Q: -3 });
    this.waves.connect(breakers).connect(place);
    const murmur = new GainNode(ctx, { gain: now.murmur });
    murmur.connect(place);
    this.murmur(murmur);
    // Slowly, as one gets nearer; and when the rider is put elsewhere, not at once.
    this.dials = {
      breakers: new Dial(breakers.gain, 0.8),
      cutoff: new Dial(this.waves.frequency, 0.8),
      murmur: new Dial(murmur.gain, 0.8),
      side: new Dial(place.pan, 0.8),
    };
    this.due = ctx.currentTime + 1.5 * random();
  }

  /** Call often. */
  update(now: number, shoreline: Shoreline | undefined): void {
    const { breakers, breakersCutoff, murmur, side } = seaSound(shoreline);
    this.dials.breakers.turn(breakers, now + 0.01);
    this.dials.cutoff.turn(breakersCutoff, now + 0.01);
    this.dials.murmur.turn(murmur, now + 0.01);
    this.dials.side.turn(side, now + 0.01);
    if (shoreline) this.rocky = shoreline.rocky;
    if (now < this.due) return;
    this.play(waveOf(this.random, this.rocky), now + LEAD);
    this.due = now + untilNextWave(this.swell.every, this.random);
  }

  /** Low, and never quite still. */
  private murmur(out: AudioNode): void {
    const { ctx, noises, random } = this;
    for (const side of [0, 1] as const) {
      const noise = loop(ctx, noises.pink[side], random());
      const heave = new GainNode(ctx, { gain: 0.65 });
      const slow = loop(ctx, noises.drift[side], random(), 0.4);
      const slower = loop(ctx, noises.drift[1 - side]!, random(), 0.23);
      for (const moving of [slow, slower]) moving.connect(new GainNode(ctx, { gain: 0.6 })).connect(heave.gain);
      noise
        .connect(new BiquadFilterNode(ctx, { type: 'highpass', frequency: 90, Q: -3 }))
        .connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 330, Q: -3 }))
        .connect(heave)
        .connect(new GainNode(ctx, { gain: SURF_LOUDNESS.murmur }))
        .connect(new StereoPannerNode(ctx, { pan: side === 0 ? -0.6 : 0.6 }))
        .connect(out);
      this.sources.push(noise, slow, slower);
    }
  }

  private play({ lasts, body, foam, from, to }: Wave, at: number): void {
    const { ctx, noises, random } = this;
    const end = at + lasts + 0.05;
    const along = new StereoPannerNode(ctx, { pan: from });
    along.pan.setValueAtTime(from, at);
    along.pan.linearRampToValueAtTime(to, at + lasts);
    along.connect(this.waves);

    const play = (buffer: AudioBuffer, loud: number, filter: BiquadFilterNode, level: GainNode, rate = 1) => {
      const noise = loop(ctx, buffer, random(), rate);
      noise.connect(new GainNode(ctx, { gain: loud })).connect(filter);
      noise.stop(end);
      filter.connect(level).connect(along);
    };
    const water = new BiquadFilterNode(ctx, { type: 'lowpass', Q: -3 });
    play(noises.pink[random() < 0.5 ? 0 : 1], SURF_LOUDNESS.body, water, follow(new GainNode(ctx, { gain: 0 }), water, body, at));

    // Foam is a great many small bubbles: some can be told apart, or it would only hiss.
    const air = new BiquadFilterNode(ctx, { type: 'bandpass', Q: 0.7 });
    const level = follow(new GainNode(ctx, { gain: 0 }), air, foam, at);
    play(noises.white, SURF_LOUDNESS.foam, air, level);
    const bubbles = loop(ctx, noises.grit, random(), 1.7);
    bubbles.connect(new GainNode(ctx, { gain: SURF_LOUDNESS.foam * 5 })).connect(air);
    bubbles.stop(end);
  }
}

/** Sends a level and a filter along the turns of a wave. */
function follow(level: GainNode, { frequency }: BiquadFilterNode, turns: readonly Turn[], start: number): GainNode {
  frequency.value = turns[0]!.hz;
  turns.forEach((turn, i) => {
    if (i === 0) {
      level.gain.setValueAtTime(turn.level, start);
      frequency.setValueAtTime(turn.hz, start);
    } else {
      level.gain.linearRampToValueAtTime(turn.level, start + turn.at);
      frequency.exponentialRampToValueAtTime(turn.hz, start + turn.at);
    }
  });
  return level;
}
