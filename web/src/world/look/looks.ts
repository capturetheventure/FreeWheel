import type { SunPosition } from '../types';

export type Rgb = readonly [red: number, green: number, blue: number];

/** A time of day together with the way it is photographed. */
export interface Look {
  sun: SunPosition;
  /** Paints the sky of a sunset over the computed one. */
  sunset?: Sunset;
  /** Scales scene light before the film curve. */
  exposure: number;
  film: Film;
  air: Air;
  /** How much water is left on the road: 0 dry, 1 after rain. */
  damp: number;
  /** Darkening at the corners of the picture, 0 to 1. */
  vignette: number;
  /** Strength of the film grain, in steps of an 8-bit display. */
  grain: number;
}

/**
 * The sky while the sun goes down. What air and dust do then is out of reach of
 * the computed sky, which knows light scattered once, so its colours are given
 * here. The haze and the light from all around follow. All are linear light as it
 * reaches the film: `exposure` leaves them alone, and sets how bright what the
 * sun shines on is beside them.
 */
export interface Sunset {
  /** Multiplies the sunlight that is left after its way through the air. */
  sunlight: Rgb;
  /** Multiplies the light from the sky where it falls on things: the colour of shade. */
  fill: Rgb;
  /** The clear sky from the horizon up: at 0, 4, 12 and 27 degrees, on the sun's side and opposite. */
  towards: readonly [Rgb, Rgb, Rgb, Rgb];
  away: readonly [Rgb, Rgb, Rgb, Rgb];
  zenith: Rgb;
  /** Light around the sun's disc. */
  glow: Rgb;
  /** Long clouds lit from below, instead of heaped ones. */
  streaks: {
    /** 0 for a clear sky, 1 for as many as there can be. */
    cover: number;
    /** What the sun lights of them: next to it, further round, and on the other side of the sky. */
    near: Rgb;
    aside: Rgb;
    far: Rgb;
    /** Where they are too thick for it. */
    body: Rgb;
  };
  /** How dark the shadows of clouds are on the land, 0 to 1: the sun shines in below most of them. */
  cloudShadow: number;
}

/** Everything that maps scene light to display colour; ends up in one lookup table. */
export interface Film {
  /** Multiplies red, green and blue light, like a warming or cooling filter. */
  balance: Rgb;
  /** Slope around middle grey in stops: 1 leaves the film curve as it is. */
  contrast: number;
  /**
   * Darkens shadows, 0 to 1, on top of `contrast`: most between black and the
   * middle tones, not at all in the lights. Above 0.5, dark detail drowns.
   */
  depth: number;
  saturation: number;
  /** Moves loud greens towards olive, 0 to 1. Summer landscapes need it. */
  olive: number;
  /** Colour added to dark and to bright tones. */
  shadows: Rgb;
  highlights: Rgb;
}

/** A layer of cloud below the summits, seen from a distance: it opens up around the rider. */
export interface CloudBank {
  /** Heights of its bottom and top above the route's lowest point, metres. */
  from: number;
  to: number;
  /** Share of the sky it covers, seen from above, 0 to 1. */
  cover: number;
  /** Share of light lost per metre in the thick of it. */
  density: number;
}

export interface Air {
  /** Share of light the mist in the valleys scatters per metre, at the route's lowest point. */
  mist: number;
  /** Metres of climbing that thin the mist to about a third. */
  mistHeight: number;
  /** Share of sunlight scattered per metre near the camera. It makes shafts visible. */
  shafts: number;
  /** Share of scattered sunlight that goes on roughly ahead, 0 to 1; the rest goes everywhere. The more, the clearer the air away from the sun. */
  forward?: number;
  /** How brightly dust and gnats light up, 1 if left out. */
  dust?: number;
  /** Light from the sky, as a multiple of what is computed. In long shadows an eye adapts, a film doesn't. */
  ambient?: number;
  /** Clouds that lie between the mountains, if any. */
  bank?: CloudBank;
}

export const LOOKS = {
  /** Mid-afternoon in summer. */
  day: {
    sun: { elevationDeg: 36, bearingDeg: 232 },
    exposure: 1.7,
    film: {
      balance: [1.03, 1, 0.965],
      contrast: 1.1,
      depth: 0.4,
      saturation: 0.96,
      olive: 0.45,
      shadows: [-0.012, 0.002, 0.022],
      highlights: [0.016, 0.004, -0.018],
    },
    air: { mist: 0.00022, mistHeight: 45, shafts: 0.0018 },
    damp: 0,
    vignette: 0.26,
    grain: 1.6,
  },
  /** The last minutes of sun. Its name is from when it was an hour earlier; settings are saved with it. */
  golden: {
    sun: { elevationDeg: 5, bearingDeg: 285 },
    sunset: {
      sunlight: [1.9, 1.35, 0.9],
      fill: [0.56, 1.16, 1.08],
      towards: [[0.8, 0.254, 0.066], [0.818, 0.26, 0.088], [0.599, 0.225, 0.15], [0.29, 0.184, 0.281]],
      away: [[0.288, 0.148, 0.178], [0.37, 0.17, 0.221], [0.2, 0.16, 0.302], [0.111, 0.138, 0.288]],
      zenith: [0.067, 0.09, 0.237],
      glow: [2.049, 0.834, 0.234],
      streaks: { cover: 0.55, near: [0.84, 0.195, 0.103], aside: [0.579, 0.134, 0.119], far: [0.422, 0.158, 0.193], body: [0.124, 0.094, 0.145] },
      cloudShadow: 0.25,
    },
    exposure: 2.6,
    film: {
      balance: [1.04, 1, 0.96],
      contrast: 1.14,
      depth: 0.4,
      saturation: 1.04,
      olive: 0.35,
      shadows: [-0.012, -0.002, 0.024],
      highlights: [0.02, 0.002, -0.02],
    },
    air: { ambient: 2.3, mist: 0.0004, mistHeight: 55, shafts: 0.0055, forward: 0.85, dust: 0.3 },
    damp: 0,
    vignette: 0.34,
    grain: 2,
  },
  /** Early, with mist lying in the valleys. */
  morning: {
    sun: { elevationDeg: 15, bearingDeg: 95 },
    exposure: 2.05,
    film: {
      balance: [0.985, 1, 1.03],
      contrast: 1.12,
      depth: 0.4,
      saturation: 0.86,
      olive: 0.35,
      shadows: [-0.014, 0.004, 0.026],
      highlights: [0.02, 0.008, -0.012],
    },
    air: { ambient: 1.9, mist: 0.0012, mistHeight: 38, shafts: 0.006 },
    damp: 0.4,
    vignette: 0.28,
    grain: 2,
  },
  /** The ungraded picture, for comparison: afternoon sun, plain film curve, clear air. */
  neutral: {
    sun: { elevationDeg: 36, bearingDeg: 232 },
    exposure: 1.7,
    film: {
      balance: [1, 1, 1],
      contrast: 1,
      depth: 0,
      saturation: 1,
      olive: 0,
      shadows: [0, 0, 0],
      highlights: [0, 0, 0],
    },
    air: { mist: 0, mistHeight: 50, shafts: 0 },
    damp: 0,
    vignette: 0,
    grain: 0,
  },
} as const satisfies Record<string, Look>;

export type LookName = keyof typeof LOOKS;
export const DEFAULT_LOOK: LookName = 'day';
