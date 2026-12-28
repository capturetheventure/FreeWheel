import type { Shoreline } from '../world/shoreline';
import { Ambience, type Scenery } from './ambience';
import { playCue, type Cue } from './cues';
import { Dial } from './dial';
import { rideSound, type Motion } from './mapping';
import { createNoises, RideVoices, type Noises } from './voices';

/** What there is to hear at one moment. */
export interface Moment extends Motion, Scenery {
  /** Where the sea is, in a landscape that has one. */
  shoreline?: Shoreline | undefined;
  paused: boolean;
}

/** More often than this, seconds, nobody hears a difference. */
const REFRESH_S = 1 / 40;
/** Scheduled a little ahead, so that the audio thread hasn't passed it yet. */
const AHEAD_S = 0.01;
/** One shift can't be told from the next one that follows sooner than this. */
const SHIFT_S = 0.07;
const FADE_OUT = 0.22;
const FADE_IN = 0.7;

/**
 * Everything that sounds, and how it goes together:
 *
 *     ride, ambience -> world (fades in pauses and while loading) -> master
 *     cues ---------------------------------------------------------^
 *
 * Knows nothing of the page, so it plays into an `OfflineAudioContext` as well.
 */
export class Mixer {
  private readonly noises: Noises;
  private readonly voices: RideVoices;
  private readonly world: GainNode;
  private readonly worldDial: Dial;
  private readonly master: GainNode;
  private readonly masterDial: Dial;
  private ambience: Ambience | null = null;
  private scenery = '';
  private refreshed = -Infinity;
  private shifted = -Infinity;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly random: () => number = Math.random,
  ) {
    this.noises = createNoises(ctx);
    this.master = new GainNode(ctx, { gain: 0 });
    this.master.connect(ctx.destination);
    this.masterDial = new Dial(this.master.gain, 0.06);
    this.world = new GainNode(ctx, { gain: 0 });
    this.world.connect(this.master);
    this.worldDial = new Dial(this.world.gain, FADE_IN);
    this.voices = new RideVoices(ctx, this.world, this.noises);
  }

  /** Call in every frame. `null` while there is no world to be in. */
  update(moment: Moment | null): void {
    const now = this.ctx.currentTime;
    if (now - this.refreshed < REFRESH_S) return;
    this.refreshed = now;
    const at = now + AHEAD_S;
    const heard = moment !== null && !moment.paused;
    this.worldDial.turn(heard ? 1 : 0, at, heard ? FADE_IN : FADE_OUT);
    if (!heard) return;
    this.voices.follow(rideSound(moment), at);
    const { landscape, look, shoreline } = moment;
    if (this.scenery !== `${landscape} ${look}`) {
      this.scenery = `${landscape} ${look}`;
      this.ambience?.leave(now);
      this.ambience = new Ambience(this.ctx, this.world, this.noises, { landscape, look }, this.random, shoreline);
    }
    this.ambience!.update(now, shoreline);
  }

  /** `loudness` as a factor. Never jumps. */
  setVolume(loudness: number): void {
    this.masterDial.turn(loudness, this.ctx.currentTime + AHEAD_S);
  }

  shift(): void {
    const at = this.ctx.currentTime + AHEAD_S;
    if (at - this.shifted < SHIFT_S) return;
    this.shifted = at;
    this.voices.shift(at);
  }

  cue(cue: Cue): void {
    playCue(this.ctx, this.master, cue, this.ctx.currentTime + 0.03);
  }
}
