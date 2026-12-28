import type { DiscoveredDevice, SensorDiscovered } from '../net/protocol';
import { holdsPower, isLimited } from './devices';
import type { AppState } from './model';

/** Without mouse, touch or a key for this long, the buttons of the ride fade out. */
export const REST_AFTER_MS = 4000;
/** They have to have been there this long in all before they do so for the first time. */
export const SEEN_FIRST_MS = 8000;
/** A button marked with a remote and then forgotten holds them up for this long. */
export const FORGOTTEN_MS = 15_000;

export interface Occasion {
  /** Paused, a dialog is open, or something needs the rider: the buttons stay. */
  held: boolean;
  /** Keyboard or remote have marked one of the buttons. */
  marked: boolean;
}

/** Whether the buttons of a ride can be seen or only its figures. Knows no DOM. */
export class Rest {
  private quiet = 0;
  private seen = 0;
  private isResting = false;
  private readonly listeners = new Set<(resting: boolean) => void>();

  get resting(): boolean {
    return this.isResting;
  }

  /** Called at once, so that a button can be marked right after waking. */
  onChange(listener: (resting: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A new ride: whoever starts it may never have seen the buttons. */
  begin(): void {
    this.seen = 0;
    this.wake();
  }

  /** Mouse, touch, a key, or a button on the remote that doesn't just shift. */
  wake(): void {
    this.quiet = 0;
    this.turn(false);
  }

  /** Only while there is a picture and the page can be seen: nobody sees the buttons otherwise. */
  update(dtMs: number, { held, marked }: Occasion): void {
    if (held) return this.wake();
    if (this.isResting) return;
    this.quiet += dtMs;
    this.seen += dtMs;
    const enough = this.quiet >= (marked ? FORGOTTEN_MS : REST_AFTER_MS);
    if (enough && this.seen >= SEEN_FIRST_MS) this.turn(true);
  }

  private turn(resting: boolean): void {
    if (resting === this.isResting) return;
    this.isResting = resting;
    for (const listener of this.listeners) listener(resting);
  }
}

/** Whether there is a question to answer or a problem to see to, as far as the model knows. */
export function needsRider(
  state: Pick<
    AppState,
    'connection' | 'session' | 'panel' | 'notices' | 'trainer' | 'resistance' | 'workout'
  >,
): boolean {
  const { connection, session, panel, notices, trainer, resistance, workout } = state;
  if (connection.state !== 'connected' || session !== 'riding' || panel !== null) return true;
  if (notices.resistance !== undefined || trainer?.control === 'blocked') return true;
  // A workout can be ridden without a trainer, and says so by itself.
  if (workout?.state === 'running') return false;
  return resistance.mode === 'erg' && trainer !== null && (!holdsPower(trainer) || isLimited(trainer));
}

/** The one of this page. */
export const rest = new Rest();

/**
 * Devices that were there during this ride and are gone. One that never came, a strap
 * left at home say, is no news; nor is one the rider has said to ride on without.
 */
export class Losses {
  private readonly had = new Set<string>();
  private readonly accepted = new Set<string>();

  of(sensors: SensorDiscovered | null): DiscoveredDevice[] {
    const inUse = sensors?.devices.filter((device) => device.active_roles.length > 0) ?? [];
    for (const { id, state } of inUse) {
      if (state !== 'connected') continue;
      this.had.add(id);
      this.accepted.delete(id); // the next time is news again
    }
    return inUse.filter(
      ({ id, state }) => state !== 'connected' && this.had.has(id) && !this.accepted.has(id),
    );
  }

  accept({ id }: Pick<DiscoveredDevice, 'id'>): void {
    this.accepted.add(id);
  }
}
