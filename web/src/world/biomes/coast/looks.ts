import { LOOKS, type Look, type LookName } from '../../look/looks';

/** Clear sea air and hard light, on sand so white that everything glows. */
export const COAST_LOOKS: Record<LookName, Look> = {
  day: {
    ...LOOKS.day,
    sun: { elevationDeg: 50, bearingDeg: 212 },
    exposure: 1.12,
    film: {
      ...LOOKS.day.film,
      balance: [1.01, 1, 0.99], contrast: 1.12, saturation: 1.1, olive: 0.25,
      shadows: [-0.008, 0, 0.012], highlights: [0.006, 0.002, -0.006],
    },
    air: { ambient: 1.1, mist: 0, mistHeight: 60, shafts: 0.0002 },
  },
  golden: {
    ...LOOKS.golden,
    sun: { elevationDeg: 4.5, bearingDeg: 275.625 },
    exposure: 2.2,
    film: { ...LOOKS.golden.film, saturation: 1.05, olive: 0.2 },
    air: { ambient: 2, mist: 0, mistHeight: 60, shafts: 0.0005, forward: 0.85, dust: 0.15 },
  },
  morning: {
    ...LOOKS.morning,
    sun: { elevationDeg: 16, bearingDeg: 95 },
    exposure: 1.65,
    film: { ...LOOKS.morning.film, balance: [1.01, 1, 1.01], saturation: 1.02, olive: 0.25 },
    air: { ambient: 1.6, mist: 0, mistHeight: 25, shafts: 0.0004 },
    damp: 0.1,
  },
  neutral: LOOKS.neutral,
};
