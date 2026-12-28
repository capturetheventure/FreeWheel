/** How big a rider is. Everything else about the body and the bike follows from it. */
export interface BodySize {
  /** Standing height in metres. */
  heightM: number;
  /** Girth relative to a lean 72 kg rider of 1.80 m. About 0.85 to 1.3. */
  build: number;
}

export const DEFAULT_BODY: BodySize = { heightM: 1.8, build: 1 };

/**
 * Distances between joint centres, in metres. The solver needs nothing else,
 * so a body from a file works once these are measured from its skeleton.
 */
export interface BodyMeasurements {
  heightM: number;
  build: number;
  /** Hip joint to knee. */
  thigh: number;
  /** Knee to ankle. */
  shin: number;
  /** Ankle joint back from and up from the ball of the foot, with the sole flat. */
  ankleBack: number;
  ankleUp: number;
  /** Middle of the hips to middle of the shoulders. */
  trunk: number;
  /** Middle of the shoulders to the base of the skull. */
  neck: number;
  upperArm: number;
  forearm: number;
  /** Wrist to knuckles. */
  hand: number;
  /** Half the distance between the hip joints, and between the shoulder joints. */
  hipHalf: number;
  shoulderHalf: number;
}

/** Average adult proportions as fractions of height (Winter's anthropometric table). */
export function measureBody({ heightM: h, build }: BodySize): BodyMeasurements {
  return {
    heightM: h,
    build,
    thigh: 0.245 * h,
    shin: 0.246 * h,
    ankleBack: 0.068 * h,
    ankleUp: 0.043 * h,
    trunk: 0.288 * h,
    neck: 0.072 * h,
    upperArm: 0.178 * h,
    forearm: 0.146 * h,
    hand: 0.048 * h,
    hipHalf: 0.049 * h,
    shoulderHalf: 0.095 * h * (0.85 + 0.15 * build),
  };
}
