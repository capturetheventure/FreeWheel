/*
 * The surf: how each wave breaks, and how much of it is heard from the road.
 * Pure: only plans; `surf.ts` plays them.
 */
import type { Shoreline } from '../world/shoreline';

/** How the sea sounds from one place. Levels are factors, 1 is close to a beach. */
export interface SeaSound {
  /** The single waves that can be told apart. */
  breakers: number;
  /** Above this, hertz, the air between has swallowed them. */
  breakersCutoff: number;
  /** All the others along the coast, together. */
  murmur: number;
  /** Where it comes from: -1 left, 1 right. */
  side: number;
}

/** Waves seem as loud as from here, metres, at 1. The road comes hardly closer. */
const NEAR = 60;
/** Without a word from the world about it, the sea is somewhere over there. */
const SOMEWHERE: Shoreline = { away: 300, height: 20, rocky: 0.5, side: 0 };

export function seaSound(shoreline: Shoreline = SOMEWHERE): SeaSound {
  const { away, height, side } = shoreline;
  const usable = (value: number) => (Number.isFinite(value) ? Math.min(Math.max(value, 0), 5000) : 5000);
  const distance = Math.max(Math.hypot(usable(away), usable(height)), NEAR * 0.8);
  return {
    breakers: NEAR / distance,
    breakersCutoff: 700 + 7500 * Math.exp(-distance / 150),
    // Comes from miles of coast, so it hardly matters where one stands.
    murmur: (NEAR / distance) ** 0.35,
    // A long shore is never on one side only, and nobody wants an hour of one ear.
    side: Number.isFinite(side) ? 0.5 * Math.min(Math.max(side, -1), 1) : 0,
  };
}

/** On the way to the next one, the level and the pitch change evenly. */
export interface Turn {
  at: number;
  level: number;
  hz: number;
}

export interface Wave {
  lasts: number;
  /** Water that falls and rolls: noise below `hz`. */
  body: Turn[];
  /** Foam that hisses and runs back over the sand: noise around `hz`. */
  foam: Turn[];
  /** It breaks from one place along the shore to another, -1 to 1. */
  from: number;
  to: number;
}

type Random = () => number;
const between = (random: Random, low: number, high: number) => low + (high - low) * random();

/**
 * Rolls in, breaks, washes up and draws back. On rock it falls harder and
 * darker, and there is no sand for it to run back over. No two are alike.
 */
export function waveOf(random: Random, rocky: number): Wave {
  const size = 0.35 + 0.65 * random() ** 1.3;
  const sand = 1 - rocky;
  const breaks = between(random, 1.8, 3.4);
  const fallen = breaks + between(random, 0.35, 0.8) * (1 - 0.4 * rocky);
  const up = fallen + between(random, 1.8, 3.4) * (0.75 + 0.35 * size);
  const lasts = up + between(random, 2.2, 3.8) * (1 - 0.35 * rocky);
  const bright = between(random, 0.85, 1.2) * (1 - 0.3 * rocky);
  const from = between(random, -0.5, 0.5);
  return {
    lasts,
    body: [
      { at: 0, level: 0, hz: 160 },
      { at: breaks, level: 0.3 * size, hz: 280 * bright },
      { at: fallen, level: size, hz: 850 * bright },
      { at: fallen + 0.35 * (up - fallen), level: 0.42 * size, hz: 560 * bright },
      { at: up, level: 0.12 * size, hz: 330 },
      { at: lasts, level: 0, hz: 220 },
    ],
    foam: [
      { at: 0, level: 0, hz: 1300 },
      { at: breaks, level: 0.03 * size, hz: 1500 },
      { at: fallen + 0.15, level: (0.4 + 0.1 * sand) * size, hz: 1900 * bright },
      { at: fallen + 0.5 * (up - fallen), level: (0.12 + 0.18 * sand) * size, hz: 2600 * bright },
      { at: up, level: (0.05 + 0.13 * sand) * size, hz: 3300 },
      { at: up + 0.5 * (lasts - up), level: (0.02 + 0.13 * sand) * size, hz: 3900 },
      { at: lasts, level: 0, hz: 3200 },
    ],
    from,
    to: from + between(random, -0.45, 0.45),
  };
}

/** Seconds from one wave to the next: a swell has a beat, but nobody could dance to it. */
export const untilNextWave = (every: number, random: Random): number => every * between(random, 0.6, 1.4);
