import { randomStream } from '../world/noise';
import { loudness } from './mapping';
import { Mixer, type Moment } from './mixer';
import { CUES, type Cue } from './cues';

/*
 * Moments of a ride, played faster than they last and without a loudspeaker.
 * Runs in a browser, for `render.test.ts`.
 */

export const SCENE_RATE = 48000;
const FRAMES = 50;
/** The volume the app starts with, and all these are played at. */
const VOLUME = 70;

export interface Scene {
  seconds: number;
  /** The moment at `t`, as the frame loop would report it. */
  at: (t: number) => Moment | null;
  /** Reports per second, if fewer do. */
  frames?: number;
  /** Another one has other calls at other times. */
  seed?: number;
  /** Once, at that time. */
  then?: readonly { at: number; do: (mixer: Mixer) => void }[];
}

const still: Moment = {
  speedMps: 0, cadenceRpm: 0, powerW: 0, paused: false, landscape: 'countryside', look: 'day',
};
const riding = (kmh: number, cadenceRpm = 0, powerW = 0): Moment => ({
  ...still, speedMps: kmh / 3.6, cadenceRpm, powerW,
});
const steady = (seconds: number, moment: Moment): Scene => ({ seconds, at: () => moment });

const pedalling = riding(25, 85, 180);
const coasting = riding(60);
const outback: Moment = { ...pedalling, landscape: 'outback', chipped: true };

/** As the coast's own routes have it: down by a beach, and high on a headland. */
const BEACH = { away: 50, height: 5, rocky: 0, side: 1 };
const HEADLAND = { away: 200, height: 68, rocky: 1, side: 1 };
const coast: Moment = { ...still, landscape: 'coast', shoreline: BEACH };

/** Fast, stopped, at top speed, backward: as in the route test, from one frame to the next. */
const JUMPS = [2.5, 4, 5.5, 7] as const;
const jumping = (t: number): Moment => {
  if (t < JUMPS[0]) return riding(80, 110, 180);
  if (t < JUMPS[1]) return riding(0);
  if (t < JUMPS[2]) return riding(80);
  if (t < JUMPS[3]) return riding(80, 110, 180);
  return riding(-80);
};

export const SCENES: Record<string, Scene> = {
  'standing-still': steady(8, still),
  'riding-25-kmh': steady(8, pedalling),
  'climbing-9-kmh-300-w': steady(8, riding(9, 70, 300)),
  'riding-25-kmh-outback-chip-seal': steady(8, outback),
  /** From asphalt to chip seal and back. */
  'chip-seal-comes-and-goes': { seconds: 9, at: (t) => ({ ...outback, chipped: t > 3 && t < 6 }) },
  'riding-25-kmh-coast': steady(8, { ...pedalling, landscape: 'coast', chipped: true, shoreline: BEACH }),
  /** From one to the other within a frame, as a jump in the route test does it. */
  'beach-headland-beach': {
    seconds: 24, at: (t) => ({ ...coast, shoreline: t > 8 && t < 16 ? { ...HEADLAND, side: -1 } : BEACH }),
  },
  'coasting-25-kmh': steady(8, riding(25)),
  'coasting-45-kmh': steady(8, riding(45)),
  'coasting-60-kmh': steady(8, coasting),
  'coasting-80-kmh': steady(8, riding(80)),
  'ramp-0-to-80-kmh': { seconds: 14, at: (t) => riding(Math.min(t / 12, 1) * 80) },
  'stops-pedalling-at-35-kmh': { seconds: 9, at: (t) => (t < 4.5 ? riding(35, 90, 220) : riding(35)) },
  'shifts': {
    seconds: 7,
    at: () => pedalling,
    then: [2, 3.4, 3.7, 4, 5.5].map((at) => ({ at, do: (mixer: Mixer) => mixer.shift() })),
  },
  'jumps': { seconds: 8.5, at: jumping },
  'pause-and-resume': { seconds: 9, at: (t) => ({ ...pedalling, paused: t > 3 && t < 6 }) },
  'loading-and-back': { seconds: 8, at: (t) => (t > 3 && t < 5 ? null : pedalling) },
  'mute-and-back': {
    seconds: 7,
    at: () => pedalling,
    then: [
      { at: 3, do: (mixer) => mixer.setVolume(0) },
      { at: 4.5, do: (mixer) => mixer.setVolume(loudness(VOLUME)) },
    ],
  },
};

for (const landscape of ['countryside', 'alpine'] as const) {
  for (const look of ['morning', 'day', 'golden'] as const) {
    SCENES[`ambience-${landscape}-${look}`] = { seconds: 24, frames: 5, at: () => ({ ...still, landscape, look }) };
  }
}
// Calls are minutes apart here. With these seeds each caller is heard once soon after the start.
for (const [look, seed] of [['morning', 281], ['day', 911], ['golden', 13]] as const) {
  SCENES[`ambience-outback-${look}`] = {
    seconds: 40, frames: 5, seed, at: () => ({ ...still, landscape: 'outback', look }),
  };
}
for (const [name, look, shoreline, seed] of [
  ['morning', 'morning', BEACH, 1], ['day-beach', 'day', BEACH, 1], ['day-headland', 'day', HEADLAND, 1], ['golden', 'golden', BEACH, 1],
] as const) {
  SCENES[`ambience-coast-${name}`] = {
    seconds: 40, frames: 5, seed, at: () => ({ ...coast, look, shoreline }),
  };
}
for (const cue of Object.keys(CUES) as Cue[]) {
  SCENES[`cue-${cue}`] = { seconds: 2.5, frames: 10, at: () => null, then: [{ at: 0.3, do: (mixer) => mixer.cue(cue) }] };
}

/** Both channels, one after the other. */
export async function render({ seconds, at, frames = FRAMES, seed = 5, then = [] }: Scene): Promise<[Float32Array, Float32Array]> {
  const ctx = new OfflineAudioContext(2, seconds * SCENE_RATE, SCENE_RATE);
  const mixer = new Mixer(ctx, randomStream(seed));
  mixer.setVolume(loudness(VOLUME));
  const due = [...then];
  const frame = (t: number) => {
    mixer.update(at(t));
    while (due.length > 0 && due[0]!.at <= t) due.shift()!.do(mixer);
  };
  frame(0);
  for (let i = 1; i < seconds * frames; i++) {
    void ctx.suspend(i / frames).then(() => {
      frame(ctx.currentTime);
      return ctx.resume();
    });
  }
  const rendered = await ctx.startRendering();
  return [rendered.getChannelData(0), rendered.getChannelData(1)];
}
