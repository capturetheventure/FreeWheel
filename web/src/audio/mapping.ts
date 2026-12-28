/** What the riding sounds follow. Speed is negative when rolling backward. */
export interface Motion {
  speedMps: number;
  cadenceRpm: number;
  powerW: number;
  /** The road is coarse chip seal instead of smooth asphalt. */
  chipped?: boolean;
}

/**
 * How the ride sounds at one moment. Levels are factors on each sound's own
 * loudness, which `voices.ts` sets: 1 is a fast ride at 60 km/h, or 90 rpm.
 */
export interface RideSound {
  wind: number;
  /** Above this, hertz, the wind has little to say. */
  windCutoff: number;
  /** How much gusts and the turbulence at the ears move the wind, 0 to 1. */
  windUnrest: number;
  tyres: number;
  /** Where the hum of the tyres is centred, hertz. */
  tyreTone: number;
  /** The rougher noise of coarse stone, as a share of the tyres: 0 on asphalt, 1 on chip seal. */
  chips: number;
  chipsTone: number;
  /** How fast grit goes by under the tyres; 1 is 30 km/h. */
  gritRate: number;
  chain: number;
  /** Links of the chain that meet the chainring per second. */
  linkHz: number;
  chainTone: number;
  /** Two of them per turn of the cranks. */
  strokeHz: number;
  /** How much each stroke can be heard, 0 to 1. */
  strokes: number;
  freehub: number;
  /** Pawls that fall into the ratchet per second. */
  tickHz: number;
}

/** Metres a road wheel rolls in one turn. */
export const WHEEL_M = 2.1;
/** Teeth of the freehub's ratchet, and of the chainring. */
export const RATCHET = 18;
export const CHAINRING = 50;

const REFERENCE_MPS = 60 / 3.6;
/** Faster than the route test goes. A sound must not follow a wrong number any further. */
const TOP_MPS = 30;
const TOP_RPM = 180;
const TOP_W = 1500;

/** Pure: the same ride always sounds the same. Whatever comes in, all that goes out is usable. */
export function rideSound({ speedMps, cadenceRpm, powerW, chipped = false }: Motion): RideSound {
  const speed = within(Math.abs(speedMps), TOP_MPS);
  const cadence = within(cadenceRpm, TOP_RPM);
  const effort = Math.min(within(powerW, TOP_W) / 250, 1.6);

  // Its pressure goes with the square of the speed. Ears get used to it, so the top is flattened.
  const air = (speed / REFERENCE_MPS) ** 1.7;
  const rolling = smoothstep(0.3, 2, speed);
  const turning = smoothstep(8, 45, cadence);
  const coasting = 1 - smoothstep(5, 25, cadence);
  return {
    wind: (1.25 * air) / (1 + 0.25 * air),
    windCutoff: 220 + 42 * speed,
    windUnrest: 0.25 + 0.2 * Math.min(speed / REFERENCE_MPS, 1),
    tyres: rolling * Math.min((speed / REFERENCE_MPS) ** 0.8, 1.3),
    tyreTone: 260 + 28 * speed,
    chips: chipped ? 1 : 0,
    chipsTone: 620 + 40 * speed,
    gritRate: Math.max(speed / 8.33, 0.05),
    chain: turning * Math.min(cadence / 90, 1.3) * (0.5 + 0.5 * effort),
    linkHz: Math.max((cadence / 60) * CHAINRING, 10),
    chainTone: 1500 + 5 * cadence + 250 * effort,
    strokeHz: Math.max(cadence / 30, 0.3),
    strokes: 0.15 + 0.2 * Math.min(effort, 1),
    // Going backward turns the cranks instead.
    freehub: speedMps > 0 ? smoothstep(0.4, 1.5, speed) * coasting * (0.6 + 0.4 * Math.min(speed / REFERENCE_MPS, 1)) : 0,
    tickHz: Math.max((speed / WHEEL_M) * RATCHET, 3),
  };
}

function within(value: number, most: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), most) : 0;
}

function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
}

/** The volume setting, 0 to 100, as a factor. Squared, so that each step sounds alike. */
export const loudness = (volume: number): number => (Math.min(Math.max(volume, 0), 100) / 100) ** 2;
