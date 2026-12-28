import type { Cue } from './cues';
import { RideEvents, type Followed } from './events';
import { loudness } from './mapping';
import { Mixer, type Moment } from './mixer';
import { prepareNoise } from './noise';

export interface SoundSettings {
  readonly current: { volume: number; muted: boolean };
  subscribe(listener: () => void): unknown;
}

/** Until nothing is heard any more and the audio thread can rest, milliseconds. */
const FADED_MS = 500;
/** What a browser takes as the permission to make a sound. */
const GESTURES = ['pointerdown', 'pointerup', 'click', 'keydown'] as const;

/**
 * The sound of the app. Silent, and without any audio at all, until the first
 * key or click; browsers don't allow it sooner.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private mixer: Mixer | null = null;
  private readonly events = new RideEvents();
  private resting: ReturnType<typeof setTimeout> | undefined;
  private broken = false;

  constructor(private readonly settings: SoundSettings) {
    // First in line, whatever the screens do with the key.
    for (const gesture of GESTURES) {
      window.addEventListener(gesture, () => this.adjust(), { capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', () => this.adjust());
    settings.subscribe(() => this.adjust());
    void prepareNoise();
  }

  /** Call in every frame, with `null` while there is no world to be in. */
  update(moment: Moment | null): void {
    if (this.ctx?.state === 'running') this.mixer?.update(moment);
  }

  /** Call whenever the state of the ride may have changed. */
  follow(state: Followed): void {
    const { cue, shifted } = this.events.next(state);
    if (cue) this.cue(cue);
    if (shifted && this.wanted) this.mixer?.shift();
  }

  /** Plays one of the short signals. Nothing happens while sound is off. */
  cue(cue: Cue): void {
    if (this.wanted) this.mixer?.cue(cue);
  }

  private get wanted(): boolean {
    const { volume, muted } = this.settings.current;
    return !muted && volume > 0 && !document.hidden;
  }

  /** Starts, stops, or changes the volume, as the settings and the browser allow. */
  private adjust(): void {
    const { wanted } = this;
    if (wanted && !this.mixer) this.create();
    const { ctx, mixer } = this;
    if (!ctx || !mixer) return;
    mixer.setVolume(wanted ? loudness(this.settings.current.volume) : 0);
    clearTimeout(this.resting);
    if (!wanted) {
      this.resting = setTimeout(() => void ctx.suspend().catch(() => {}), FADED_MS);
    } else if (ctx.state !== 'running') {
      // Refused until the next gesture, which comes here again.
      ctx.resume().catch(() => {});
    }
  }

  private create(): void {
    // Asking for it before there was a gesture leaves a warning in the console.
    if (this.broken || !(navigator.userActivation?.isActive ?? true)) return;
    try {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.mixer = new Mixer(this.ctx);
    } catch (error) {
      this.broken = true;
      console.warn('[freewheel] no sound:', error);
    }
  }
}
