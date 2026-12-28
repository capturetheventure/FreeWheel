import type { SunPosition } from '../types';
import { LOOKS, type LookName } from './looks';
import { TIERS, type TierName } from './quality';

export interface WorldSettings {
  /** Time of day and grading. */
  look?: LookName;
  /** Replaces the look's own sun. */
  sun?: SunPosition;
  /** Fixed amount of detail. Left out, it starts high and adapts to the machine. */
  quality?: TierName | undefined;
}

/** Reads `look`, `sun` (elevation,bearing in degrees) and `quality` from a page address. */
export function worldSettings(params: URLSearchParams): WorldSettings {
  const settings: WorldSettings = {};
  const look = params.get('look');
  if (look !== null && Object.hasOwn(LOOKS, look)) settings.look = look as LookName;
  const quality = params.get('quality');
  if (quality !== null && Object.hasOwn(TIERS, quality)) settings.quality = quality as TierName;
  const sun = params.get('sun')?.split(',').map(Number) ?? [];
  if (sun.length === 2 && sun.every(Number.isFinite)) {
    const [elevation, bearing] = sun as [number, number];
    settings.sun = { elevationDeg: Math.min(Math.max(elevation, 3), 85), bearingDeg: bearing };
  }
  return settings;
}
