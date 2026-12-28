import { LOOKS, type Look, type LookName } from '../../look/looks';

/**
 * The same times of day in the mountains. Thin air: more contrast and depth of
 * colour, next to no shafts of light. Mist collects in the valley as cloud.
 */
export const ALPINE_LOOKS: Record<LookName, Look> = {
  day: {
    ...LOOKS.day,
    sun: { elevationDeg: 43, bearingDeg: 215 },
    exposure: 1.42,
    film: {
      ...LOOKS.day.film,
      balance: [1.015, 1, 0.985],
      contrast: 1.13,
      saturation: 1,
      olive: 0.35,
      shadows: [-0.014, 0, 0.026],
    },
    air: { ambient: 1.25, mist: 0.00002, mistHeight: 90, shafts: 0.0005, bank: { from: 150, to: 330, cover: 0.2, density: 0.0028 } },
  },
  /** Low sun that turns pale rock orange and pink. */
  golden: {
    ...LOOKS.golden,
    sun: { elevationDeg: 9, bearingDeg: 262 },
    sunset: {
      ...LOOKS.golden.sunset,
      // Thin air leaves more of it, and less red than the walls deserve.
      sunlight: [1.5, 0.6, 0.27],
    },
    exposure: 1.6,
    film: {
      ...LOOKS.golden.film,
      contrast: 1.16,
      saturation: 1.12,
    },
    air: { ambient: 2.5, mist: 0.000012, mistHeight: 120, shafts: 0.0003, forward: 0.85, dust: 0.2, bank: { from: 290, to: 380, cover: 0.24, density: 0.0035 } },
  },
  /** Cloud lies in the valley; the road climbs out of it. */
  morning: {
    ...LOOKS.morning,
    sun: { elevationDeg: 19, bearingDeg: 105 },
    exposure: 1.45,
    film: { ...LOOKS.morning.film, balance: [0.99, 1, 1.02], saturation: 0.93 },
    air: { ambient: 2.3, mist: 0.0012, mistHeight: 45, shafts: 0.0014, bank: { from: -160, to: 260, cover: 0.55, density: 0.006 } },
    damp: 0.3,
  },
  neutral: LOOKS.neutral,
};
