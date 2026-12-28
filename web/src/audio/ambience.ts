import type { BiomeName } from '../net/protocol';
import type { LookName } from '../world/look/looks';
import type { Shoreline } from '../world/shoreline';
import { answerOf, callOf, habitat, pauseUntilNext, type Air, type Call, type Habitat } from './calls';
import { surroundings } from './noise';
import { Surf } from './surf';
import { loop, type Noises } from './voices';

/** At full volume. The first numbers to turn if the surroundings are too much, or too little. */
export const AMBIENCE_LOUDNESS = { calls: 0.09, air: 0.09 };

/** Calls are arranged this far ahead, seconds, so that a late frame doesn't cut into one. */
const LEAD = 0.15;

/** A gust reaches the right ear this much later than the left one, seconds. */
const CROSSING = 0.5;

/** How rough a voice is, cents, and what its throat lets through: hertz, sharpness, level. */
const THROATS: Record<'caw' | 'cry', { hoarse: number; tones: readonly (readonly [number, number, number])[] }> = {
  caw: { hoarse: 3200, tones: [[1150, 2.5, 2.4], [2100, 4, 1.5]] },
  cry: { hoarse: 1100, tones: [[1500, 1.6, 1.5], [2900, 2.5, 0.7]] },
};

export interface Scenery {
  landscape: BiomeName;
  look: LookName;
}

/** What can be heard of one landscape at one time of day. For another, make another. */
export class Ambience {
  private readonly habitat: Habitat;
  private readonly bus: GainNode;
  private readonly echo: ConvolverNode;
  private readonly always: AudioScheduledSourceNode[];
  private readonly surf: Surf | null;
  /** When each caller is due, on the clock of the context. */
  private readonly due: number[];

  constructor(
    private readonly ctx: BaseAudioContext,
    out: AudioNode,
    private readonly noises: Noises,
    { landscape, look }: Scenery,
    private readonly random: () => number = Math.random,
    shoreline?: Shoreline,
  ) {
    this.habitat = habitat(landscape, look);
    this.bus = new GainNode(ctx, { gain: 0 });
    this.bus.gain.setTargetAtTime(this.habitat.level, ctx.currentTime, 0.8);
    this.bus.connect(out);
    this.echo = new ConvolverNode(ctx, { buffer: answerBuffer(ctx, landscape) });
    this.echo.connect(this.bus);
    this.always = this.air();
    const { surf } = this.habitat;
    this.surf = surf ? new Surf(ctx, this.bus, noises, surf, random, shoreline) : null;
    if (this.surf) this.always.push(...this.surf.sources);
    this.due = this.habitat.callers.map(({ every }) => ctx.currentTime + every * random());
  }

  /** Call often. Whoever is due calls, and the sea comes and goes with the road. */
  update(now: number, shoreline?: Shoreline): void {
    this.surf?.update(now, shoreline);
    this.habitat.callers.forEach(({ caller, every, level, nearest = 0.3 }, i) => {
      if (now < this.due[i]!) return;
      const call = callOf(caller, this.random);
      const last = call.notes.at(-1)!;
      this.play(call, now + LEAD, level, nearest);
      this.due[i] = now + LEAD + last.at + last.lasts + pauseUntilNext(every, this.random);
    });
  }

  /** Fades out and is gone. */
  leave(now: number): void {
    this.bus.gain.setTargetAtTime(0, now, 0.3);
    const [first] = this.always;
    for (const source of this.always) source.stop(now + 2.5);
    first!.onended = () => this.bus.disconnect();
  }

  private air(): AudioScheduledSourceNode[] {
    const { ctx, noises, habitat } = this;
    const sources: AudioScheduledSourceNode[] = [];
    const keep = (source: AudioBufferSourceNode) => (sources.push(source), source);
    const gain = (value: number) => new GainNode(ctx, { gain: value });
    const gusty = habitat.air.some(({ gusts }) => gusts);
    const gentle = habitat.air.some(({ gusts }) => !gusts);
    // Not the same weather every time.
    const since = gusty ? [this.random(), this.random()] as const : null;
    for (const side of [0, 1] as const) {
      const breeze = gain(1);
      if (gentle) keep(loop(ctx, noises.drift[side], 0.8, 0.5)).connect(breeze);
      // Two slow movements of different length, so that no gust comes back on time.
      const weather = gain(0.75);
      if (since) {
        for (const [i, pace] of [[0, 0.25], [1, 0.17]] as const) {
          const buffer = noises.drift[i];
          const from = (since[i] + 1 - (side * CROSSING * pace) / buffer.duration) % 1;
          keep(loop(ctx, buffer, from, pace)).connect(weather);
        }
      }
      const place = new StereoPannerNode(ctx, { pan: side === 0 ? -0.8 : 0.8 });
      place.connect(this.bus);
      habitat.air.forEach(({ hz, q, level, gusts }, i) => {
        const tone = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: hz, Q: q });
        const swell = gain(gusts ? 0 : 0.6);
        const moving = gusts ? weather : breeze;
        if (gusts) moving.connect(new WaveShaperNode(ctx, { curve: gustsOf(gusts) })).connect(swell.gain);
        else moving.connect(gain(0.6)).connect(swell.gain);
        moving.connect(gain(500)).connect(tone.detune);
        keep(loop(ctx, noises.pink[side], (0.25 + 0.31 * i) % 1))
          .connect(tone)
          .connect(swell)
          .connect(gain(level * AMBIENCE_LOUDNESS.air))
          .connect(place);
      });
    }
    return sources;
  }

  private play({ voice, notes }: Call, at: number, loudness: number, nearest: number): void {
    const { ctx, random } = this;
    const last = notes.at(-1)!;
    const end = at + last.at + last.lasts + 0.05;
    /** 0 is by the road, 1 is as far as one can hear. */
    const away = nearest + (1 - nearest) * random();
    const envelope = new GainNode(ctx, { gain: 0 });
    const pitches = this.source(voice, notes[0]!.from, envelope, at, end);
    // Whistled notes are rounded; what rasps is short and rough anyway.
    const edge = voice === 'whistle' ? 0.012 : 0.006;
    for (const note of notes) {
      const from = at + note.at;
      const to = from + note.lasts;
      const { rise = Math.min(edge, note.lasts / 3), fall = rise } = note;
      pitches.setValueAtTime(note.from, from);
      if (note.over) pitches.exponentialRampToValueAtTime(note.over, from + note.lasts * 0.3);
      pitches.exponentialRampToValueAtTime(note.to, to);
      envelope.gain.setValueAtTime(0, from);
      envelope.gain.linearRampToValueAtTime(note.level, from + rise);
      envelope.gain.setValueAtTime(note.level, to - fall);
      envelope.gain.linearRampToValueAtTime(0, to);
    }
    // Far away sounds lose their highs, and there is more of the land in them.
    const air = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 11000 - 7000 * away, Q: -3 });
    const level = new GainNode(ctx, { gain: loudness * AMBIENCE_LOUDNESS.calls * (1 - 0.75 * away) });
    const place = new StereoPannerNode(ctx, { pan: (random() * 2 - 1) * 0.85 });
    envelope.connect(air).connect(level).connect(place).connect(this.bus);
    place.connect(new GainNode(ctx, { gain: 0.3 + 0.9 * away })).connect(this.echo);
  }

  /** Something that sounds from `at` to `end`; gives back what moves its pitch. */
  private source(voice: Call['voice'], pitch: number, to: AudioNode, at: number, end: number): AudioParam {
    const { ctx, noises, random } = this;
    if (voice === 'whistle' || voice === 'caw' || voice === 'cry') {
      const tone = new OscillatorNode(ctx, { frequency: pitch, type: voice === 'whistle' ? 'sine' : 'sawtooth' });
      tone.start(at);
      tone.stop(end);
      if (voice === 'whistle') {
        tone.connect(to);
        return tone.frequency;
      }
      // What makes it hoarse, and the throat that it comes through.
      const breath = loop(ctx, noises.white, random());
      breath.stop(end);
      breath
        .connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 160 }))
        .connect(new GainNode(ctx, { gain: THROATS[voice].hoarse }))
        .connect(tone.detune);
      for (const [hz, q, level] of THROATS[voice].tones) {
        tone
          .connect(new BiquadFilterNode(ctx, { type: 'bandpass', frequency: hz, Q: q }))
          .connect(new GainNode(ctx, { gain: level }))
          .connect(to);
      }
      return tone.frequency;
    }
    const noise = loop(ctx, noises.white, random());
    const band = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: pitch, Q: voice === 'drone' ? 6 : 2.5 });
    noise.connect(band);
    noise.stop(end);
    if (voice === 'rasp') {
      band.connect(to);
      return band.frequency;
    }
    const shaken = new GainNode(ctx, { gain: 0.55 });
    const shake = new OscillatorNode(ctx, { frequency: 95 + 40 * random() });
    shake.connect(new GainNode(ctx, { gain: 0.45 })).connect(shaken.gain);
    // A little faster and slower all the time, as no machine would be.
    const unsteady = loop(ctx, noises.drift[0], random(), 4);
    unsteady.connect(new GainNode(ctx, { gain: 150 })).connect(shake.detune);
    unsteady.stop(end);
    shake.start(at);
    shake.stop(end);
    // So narrow a band has little of the noise left in it.
    band.connect(new GainNode(ctx, { gain: 3 })).connect(shaken).connect(to);
    return band.frequency;
  }
}

/** From slow movement between -1 and 1 to loudness: only its rare tops are a gust. */
function gustsOf({ calm, peak }: NonNullable<Air['gusts']>): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: 257 }, (_, i) => calm + (peak - calm) * (i / 256) ** 4);
}

const answers = new Map<string, AudioBuffer>();

/** Kept, since the light changes more often than the land. */
function answerBuffer(ctx: BaseAudioContext, landscape: BiomeName): AudioBuffer {
  const { sampleRate } = ctx; // a convolver takes no other
  const key = `${landscape} ${sampleRate}`;
  let answer = answers.get(key);
  if (!answer) {
    const sides = surroundings(sampleRate, answerOf(landscape), 31);
    answer = ctx.createBuffer(2, sides[0].length, sampleRate);
    for (const i of [0, 1] as const) answer.copyToChannel(sides[i], i);
    answers.set(key, answer);
  }
  return answer;
}
