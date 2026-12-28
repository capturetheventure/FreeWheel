import { LOOKS, type Look, type LookName } from '../../look/looks';

/** Dry, clear air over red ground: hard light at noon, and an evening in which the earth itself glows. */
export const OUTBACK_LOOKS: Record<LookName, Look> = {
  day: {
    ...LOOKS.day,
    sun: { elevationDeg: 52, bearingDeg: 208 },
    exposure: 1.22,
    film: {
      ...LOOKS.day.film,
      balance: [1.02, 1, 0.985], contrast: 1.12, saturation: 1.08, olive: 0.2,
      shadows: [-0.008, 0, 0.014], highlights: [0.01, 0.002, -0.01],
    },
    air: { ambient: 1.15, mist: 0, mistHeight: 60, shafts: 0.0002 },
  },
  /** The sun goes down at the end of the long road west, and the sky burns over ground that only just glows. */
  golden: {
    ...LOOKS.golden,
    sun: { elevationDeg: 3.5, bearingDeg: 274 },
    sunset: {
      ...LOOKS.golden.sunset,
      sunlight: [1.65, 1.1, 0.68],
      fill: [0.6, 1.4, 1.02],
      towards: [[0.95, 0.36, 0.035], [0.88, 0.43, 0.13], [0.5, 0.33, 0.29], [0.17, 0.17, 0.36]],
      away: [[0.34, 0.14, 0.19], [0.4, 0.16, 0.25], [0.17, 0.16, 0.38], [0.075, 0.13, 0.36]],
      zenith: [0.05, 0.085, 0.26],
      glow: [1.35, 0.62, 0.12],
      streaks: { cover: 0.94, near: [1.35, 0.17, 0.015], aside: [1, 0.14, 0.1], far: [0.7, 0.16, 0.21], body: [0.15, 0.1, 0.17] },
    },
    exposure: 2.1,
    film: { ...LOOKS.golden.film, contrast: 1.14, saturation: 0.98, olive: 0.2 },
    air: { ambient: 1.9, mist: 0.00001, mistHeight: 60, shafts: 0.0004, forward: 0.85, dust: 0.2 },
  },
  morning: {
    ...LOOKS.morning,
    sun: { elevationDeg: 15, bearingDeg: 95 },
    exposure: 1.8,
    film: { ...LOOKS.morning.film, balance: [1.02, 1, 1], saturation: 1.02, olive: 0.2 },
    air: { ambient: 1.6, mist: 0.00006, mistHeight: 25, shafts: 0.0008 },
    damp: 0,
  },
  neutral: LOOKS.neutral,
};
