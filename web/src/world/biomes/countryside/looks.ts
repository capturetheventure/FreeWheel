import { LOOKS, type Look, type LookName } from '../../look/looks';

/**
 * Fields under a wide sky. By day the air is clear after rain: fresh green, and blue above it.
 * In the morning mist lies in the hollows, but what is close keeps its colour.
 */
export const COUNTRYSIDE_LOOKS: Record<LookName, Look> = {
  ...LOOKS,
  day: {
    ...LOOKS.day,
    exposure: 1.5,
    film: {
      ...LOOKS.day.film,
      balance: [0.995, 1, 1.01],
      contrast: 1.14,
      saturation: 1.2,
      olive: 0.2,
      shadows: [-0.01, 0.002, 0.014],
      highlights: [0.004, 0.002, -0.004],
    },
    air: { mist: 0.00005, mistHeight: 45, shafts: 0.0006 },
  },
  morning: {
    ...LOOKS.morning,
    exposure: 1.8,
    film: {
      ...LOOKS.morning.film,
      balance: [1.015, 1, 1.01],
      contrast: 1.15,
      saturation: 1.12,
      olive: 0.2,
      shadows: [-0.012, 0.002, 0.02],
      highlights: [0.018, 0.006, -0.012],
    },
    air: { ambient: 1.7, mist: 0.0006, mistHeight: 26, shafts: 0.0035 },
  },
};
