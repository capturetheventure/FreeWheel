import { LOOKS, type Look, type LookName } from '../../look/looks';

/** Fields under a wide sky. By day the air is clear after rain: fresh green, and blue above it. */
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
};
