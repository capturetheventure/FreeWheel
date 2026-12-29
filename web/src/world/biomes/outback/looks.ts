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
      towards: [[0.891, 0.372, 0.086], [0.835, 0.439, 0.175], [0.484, 0.334, 0.299], [0.172, 0.172, 0.339]],
      away: [[0.297, 0.153, 0.189], [0.349, 0.176, 0.241], [0.172, 0.165, 0.323], [0.092, 0.131, 0.297]],
      zenith: [0.055, 0.09, 0.264],
      glow: [1.16, 0.569, 0.164],
      streaks: { cover: 0.62, near: [0.869, 0.19, 0.1], aside: [0.73, 0.191, 0.166], far: [0.497, 0.199, 0.227], body: [0.14, 0.105, 0.154] },
    },
    exposure: 2.1,
    film: { ...LOOKS.golden.film, contrast: 1.14, saturation: 0.94, olive: 0.2 },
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
