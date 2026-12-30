import type { TierName } from '../look/quality';

/** Up to where animals are drawn, metres from the camera. Nearer on low, where they cost most and are blurred anyway. */
export const SHOWN: Record<TierName, number> = { high: 520, medium: 520, low: 300 };
/** Over the last metres they shrink to nothing, so that none pops up. */
const SHRINKS_OVER = 80;

/** What is left of an animal's size so far away: 1 up close, 0 where it is no longer drawn. */
export const sizeAt = (distance: number, tier: TierName): number => Math.min(Math.max((SHOWN[tier] - distance) / SHRINKS_OVER, 0), 1);
