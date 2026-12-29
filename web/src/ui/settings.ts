/** What the browser remembers. Works, forgetfully, where storage is blocked. */
import { DEFAULT_KIT_NAME, type KitName } from '../rider/kit';

/**
 * A rider's own settings. The bridge keeps them as profiles, see `riders.ts`;
 * what is in this browser counts only with a bridge that has none.
 */
export interface Rider {
  riderKg: number;
  bikeKg: number;
  /** Functional threshold power: what they can hold for about an hour. Workouts are shares of it. */
  ftpW: number;
  /** Only for the figure on the road. */
  heightCm: number;
  /** What they wear and ride. */
  kit: KitName;
  /** The ride pauses when they stop pedalling. */
  autoPause: boolean;
  /** How much of the hills the trainer lets them feel. */
  difficultyPct: number;
  /** Who rides along; see `ghost.ts`. */
  ghost: string;
}

export interface Settings {
  /** The kit is kept with the view, where it was before there were profiles. The rest never was. */
  rider: Pick<Rider, 'riderKg' | 'bikeKg' | 'ftpW'>;
  /** The latest ERG target, to start from next time. */
  ergWatts: number;
}

export const LIMITS = {
  riderKg: { min: 25, max: 250 },
  bikeKg: { min: 3, max: 40 },
  ftpW: { min: 50, max: 600 },
  heightCm: { min: 140, max: 210 },
  difficultyPct: { min: 0, max: 100 },
  watts: { min: 20, max: 1000 },
} as const;

/** The masses are what the bridge assumes until it is told. The FTP is a fit beginner's. */
export const DEFAULTS: Settings & { rider: Rider } = {
  rider: {
    ...{ riderKg: 75, bikeKg: 8, ftpW: 200, heightCm: 180, kit: DEFAULT_KIT_NAME },
    ...{ autoPause: true, difficultyPct: 100, ghost: 'best' },
  },
  ergWatts: 150,
};

const KEY = 'freewheel.settings';

export type Store = Pick<Storage, 'getItem' | 'setItem'>;

export function browserStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null; // blocked by the browser's privacy settings
  }
}

export function loadSettings(store: Store | null): Settings {
  let saved: unknown;
  try {
    saved = JSON.parse(store?.getItem(KEY) ?? 'null');
  } catch {
    saved = null;
  }
  const { rider, ergWatts } = (saved ?? {}) as Partial<Settings>;
  return {
    rider: {
      riderKg: within(rider?.riderKg, LIMITS.riderKg) ?? DEFAULTS.rider.riderKg,
      bikeKg: within(rider?.bikeKg, LIMITS.bikeKg) ?? DEFAULTS.rider.bikeKg,
      ftpW: within(rider?.ftpW, LIMITS.ftpW) ?? DEFAULTS.rider.ftpW,
    },
    ergWatts: within(ergWatts, LIMITS.watts) ?? DEFAULTS.ergWatts,
  };
}

export function saveSettings(store: Store | null, settings: Settings): void {
  try {
    store?.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage full or blocked: the settings still hold for this visit.
  }
}

/** Where the active rider is remembered. */
export const RIDER_KEY = 'freewheel.rider';

/** Calls back when another window of this browser changed the settings, or the rider. */
export function onSettingsChanged(callback: () => void): void {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === RIDER_KEY) callback();
  });
}

function within(value: unknown, { min, max }: { min: number; max: number }): number | null {
  return typeof value === 'number' && value >= min && value <= max ? value : null;
}
