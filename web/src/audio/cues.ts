export type Cue =
  | 'ride-started'
  | 'ride-paused'
  | 'ride-finished'
  /** A workout: another segment is coming up. */
  | 'segment-coming'
  /** A workout: the segment has changed. */
  | 'segment-changed';

/** One stroke of a soft mallet on wood. */
interface Strike {
  at: number;
  hz: number;
  /** 0 to 1. */
  level: number;
  /** Seconds until little is left. */
  ring: number;
}

const D5 = 587.3, FIS5 = 740, A5 = 880, D6 = 1174.7;

export const CUES: Record<Cue, readonly Strike[]> = {
  'ride-started': [{ at: 0, hz: D5, level: 0.8, ring: 0.35 }, { at: 0.14, hz: A5, level: 1, ring: 0.6 }],
  'ride-paused': [{ at: 0, hz: A5, level: 0.7, ring: 0.3 }, { at: 0.16, hz: D5, level: 0.7, ring: 0.5 }],
  'ride-finished': [
    { at: 0, hz: D5, level: 0.7, ring: 0.4 },
    { at: 0.15, hz: FIS5, level: 0.8, ring: 0.4 },
    { at: 0.3, hz: A5, level: 0.9, ring: 0.5 },
    { at: 0.5, hz: D6, level: 1, ring: 1 },
  ],
  // Dry knocks: something to listen for, that doesn't sound like the change itself.
  'segment-coming': [
    { at: 0, hz: A5, level: 0.6, ring: 0.1 },
    { at: 0.22, hz: A5, level: 0.6, ring: 0.1 },
    { at: 0.44, hz: A5, level: 0.6, ring: 0.1 },
  ],
  'segment-changed': [{ at: 0, hz: A5, level: 0.8, ring: 0.3 }, { at: 0.11, hz: D6, level: 1, ring: 0.7 }],
};

/** At full volume. */
export const CUE_LOUDNESS = 0.28;

/** What a bar of wood adds to its note: how high, how loud, and how soon it is gone. */
const OVERTONES = [[1, 1, 1], [3.93, 0.22, 0.3], [9.2, 0.06, 0.1]] as const;
const ATTACK = 0.003;

export function playCue(ctx: BaseAudioContext, out: AudioNode, cue: Cue, at: number): void {
  for (const strike of CUES[cue]) {
    for (const [ratio, level, lasts] of OVERTONES) {
      const from = at + strike.at;
      const fade = (strike.ring * lasts) / 4;
      const tone = new OscillatorNode(ctx, { frequency: strike.hz * ratio });
      const envelope = new GainNode(ctx, { gain: 0 });
      envelope.gain.setValueAtTime(0, from);
      envelope.gain.linearRampToValueAtTime(strike.level * level * CUE_LOUDNESS, from + ATTACK);
      envelope.gain.setTargetAtTime(0, from + ATTACK, fade);
      tone.connect(envelope).connect(out);
      tone.start(from);
      tone.stop(from + ATTACK + fade * 9);
    }
  }
}
