import { DISTANCE, LIFT, type Framing } from '../camera/orbit';
import { KITS, type KitName } from '../rider/kit';
import type { LookName } from '../world/look/looks';
import type { TierName } from '../world/look/quality';
import type { WorldSettings } from '../world/look/settings';
import type { Store } from './settings';

/** How the ride is shown. Up to the rider, and nothing the bridge needs to know. */
export interface View {
  /** `route`: the light that suits the route, see `route/light.ts`. */
  look: LookName | 'route';
  quality: TierName | 'auto';
  /** Of the rider without a profile, see `riders.ts`. */
  kit: KitName;
  /** Of everything that sounds, 0 to 100. */
  volume: number;
  muted: boolean;
  /** How high and how far away the camera is, if not as usual. */
  framing?: Framing | undefined;
  /** Set if the camera keeps still instead of drifting a little. */
  steady?: boolean;
  /** Set if the buttons stay on screen during a ride instead of fading out. */
  keepButtons?: boolean;
}

/** `neutral`, the ungraded look, is for comparing pictures: only the address has it. */
export const LOOK_CHOICES: readonly { value: View['look']; name: string }[] = [
  { value: 'route', name: 'By route' },
  { value: 'morning', name: 'Morning' },
  { value: 'day', name: 'Afternoon' },
  { value: 'golden', name: 'Sunset' },
];

export const QUALITY_CHOICES: readonly { value: View['quality']; name: string }[] = [
  { value: 'auto', name: 'Automatic' },
  { value: 'high', name: 'High' },
  { value: 'medium', name: 'Medium' },
  { value: 'low', name: 'Low' },
];

export const KIT_CHOICES: readonly { value: KitName; name: string }[] = (
  Object.keys(KITS) as KitName[]
).map((value) => ({ value, name: KITS[value].name }));

const DEFAULTS: View = { look: 'route', quality: 'auto', kit: 'blue', volume: 70, muted: false };
/** Apart from the other settings, which are written as a whole. */
const KEY = 'freewheel.view';
/** What is saved says since when: until 1, `day` was also there for those who had never chosen. */
const VERSION = 2;

/**
 * The chosen view, remembered by this browser. What the page's address says
 * comes first, until the rider chooses something else here; it is not saved.
 */
export class ViewSettings {
  private saved: View;
  private fromAddress: Partial<View>;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: Store | null,
    { look, quality }: Pick<WorldSettings, 'look' | 'quality'> = {},
  ) {
    this.saved = load(store);
    this.fromAddress = { ...(look && { look }), ...(quality && { quality }) };
  }

  get current(): View {
    return { ...this.saved, ...this.fromAddress };
  }

  choose(change: Partial<View>): void {
    this.saved = { ...this.saved, ...change };
    for (const key of Object.keys(change) as (keyof View)[]) delete this.fromAddress[key];
    try {
      this.store?.setItem(KEY, JSON.stringify({ ...this.saved, version: VERSION }));
    } catch {
      // Storage full or blocked: the choice still holds for this visit.
    }
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function load(store: Store | null): View {
  type Saved = Partial<View & { version: number }> | null;
  let saved: Saved = null;
  try {
    saved = JSON.parse(store?.getItem(KEY) ?? 'null') as Saved;
  } catch {
    // Not ours, or damaged.
  }
  const known = <T>(choices: readonly { value: T }[], value: unknown, otherwise: T): T =>
    choices.find((choice) => choice.value === value)?.value ?? otherwise;
  const chosen = saved?.version !== undefined || saved?.look !== 'day';
  return {
    look: chosen ? known(LOOK_CHOICES, saved?.look, DEFAULTS.look) : DEFAULTS.look,
    quality: known(QUALITY_CHOICES, saved?.quality, DEFAULTS.quality),
    kit: known(KIT_CHOICES, saved?.kit, DEFAULTS.kit),
    volume: isVolume(saved?.volume) ? saved.volume : DEFAULTS.volume,
    muted: saved?.muted === true,
    ...(isFraming(saved?.framing) && { framing: saved.framing }),
    ...(typeof saved?.steady === 'boolean' && { steady: saved.steady }),
    ...(saved?.keepButtons === true && { keepButtons: true }),
  };
}

/** Whether the camera keeps still. Until it was chosen here, as the system prefers it. */
export const stillness = (steady: boolean | undefined): boolean =>
  steady ?? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const isFraming = (value: unknown): value is Framing => {
  const { lift, distance } = (value ?? {}) as Partial<Record<keyof Framing, unknown>>;
  const between = (x: unknown, { min, max }: typeof LIFT | typeof DISTANCE) =>
    typeof x === 'number' && x >= min && x <= max;
  return between(lift, LIFT) && between(distance, DISTANCE);
};

const isVolume = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 100;
