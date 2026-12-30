import type { BiomeName } from '../net/protocol';
import type { LookName } from '../world/look/looks';
import type { Swell } from './surf';

/*
 * Who is out there, and what they say. Pure: only plans; `ambience.ts` plays it.
 */

export type Caller =
  | 'tit' | 'chaffinch' | 'blackbird' | 'sparrow' | 'grasshopper' | 'cricket' | 'chough' | 'buzzard'
  | 'crow' | 'kite' | 'flock' | 'cicada' | 'gull' | 'heathbird' | 'cowbell';

/** One uninterrupted sound, seconds and hertz. */
export interface Note {
  at: number;
  lasts: number;
  from: number;
  to: number;
  /** Its pitch on the way, soon after the start, if it doesn't go straight there. */
  over?: number;
  /** 0 to 1. */
  level: number;
  /** Seconds it takes to get there, and to end. Next to nothing if not given. */
  rise?: number;
  fall?: number;
}

export interface Call {
  /**
   * `whistle`: a pure tone. `rasp`: noise around the note's pitch. `drone`: the same,
   * shaken a hundred times a second. `caw`: a hoarse throat, the note is its lowest tone.
   * `cry`: the same, but clearer and higher.
   */
  voice: 'whistle' | 'rasp' | 'drone' | 'caw' | 'cry';
  notes: Note[];
}

type Random = () => number;
const between = (random: Random, low: number, high: number) => low + (high - low) * random();
const count = (random: Random, low: number, high: number) => Math.floor(between(random, low, high + 1));

/** Never the same twice: pitch, pace and length are the bird's own each time. */
const CALLS: Record<Caller, (random: Random) => Call> = {
  /** Two notes, over and over, like a squeaky pump. */
  tit(random) {
    const high = between(random, 4300, 5200);
    const low = high * between(random, 0.74, 0.82);
    const pace = between(random, 0.26, 0.34);
    const notes = repeat(count(random, 3, 6), (i) => [
      { at: i * pace, lasts: 0.09, from: high * 1.02, to: high, level: 0.8 },
      { at: i * pace + pace * 0.45, lasts: 0.12, from: low * 1.03, to: low, level: 1 },
    ]);
    return { voice: 'whistle', notes };
  },
  /** Tumbles down, faster and faster, and ends in a flourish. */
  chaffinch(random) {
    const notes: Note[] = [];
    const top = between(random, 4300, 5000);
    const many = count(random, 9, 13);
    let at = 0;
    for (let i = 0; i < many; i++) {
      const down = i / many;
      const pitch = top * (1 - 0.42 * down);
      const lasts = between(random, 0.045, 0.06) * (1 - 0.25 * down);
      notes.push({ at, lasts, from: pitch * 1.18, to: pitch * 0.88, level: 0.55 + 0.4 * down });
      at += lasts + 0.075 * (1 - 0.45 * down);
    }
    notes.push({ at: at + 0.02, lasts: 0.1, from: 2500, to: 4100, level: 0.9 });
    notes.push({ at: at + 0.14, lasts: 0.13, from: 4300, to: 2300, level: 0.8 });
    return { voice: 'whistle', notes };
  },
  /** Slow and fluted, then a hurried twitter that nobody is meant to hear. */
  blackbird(random) {
    const notes: Note[] = [];
    let at = 0;
    let pitch = between(random, 1900, 2400);
    for (let i = count(random, 4, 6); i > 0; i--) {
      const next = Math.min(Math.max(pitch * between(random, 0.78, 1.28), 1600), 2900);
      const lasts = between(random, 0.12, 0.28);
      notes.push({ at, lasts, from: pitch, to: next, level: between(random, 0.7, 1) });
      at += lasts + between(random, 0.03, 0.1);
      pitch = next;
    }
    for (let i = count(random, 3, 6); i > 0; i--) {
      const high = between(random, 3800, 6000);
      notes.push({ at, lasts: 0.04, from: high, to: high * between(random, 0.75, 1.2), level: 0.22 });
      at += between(random, 0.055, 0.08);
    }
    return { voice: 'whistle', notes };
  },
  sparrow(random) {
    let at = 0;
    const notes = repeat(count(random, 2, 5), () => {
      const pitch = between(random, 3000, 3900);
      const note = { at, lasts: 0.07, from: pitch * 1.25, to: pitch * 0.85, level: between(random, 0.6, 1) };
      at += between(random, 0.22, 0.5);
      return [note];
    });
    return { voice: 'whistle', notes };
  },
  /** Swells, buzzes for a second or two, stops. */
  grasshopper(random) {
    const pace = between(random, 0.05, 0.065);
    const many = count(random, 16, 36);
    const pitch = between(random, 6300, 7600);
    const notes = repeat(many, (i) => [
      { at: i * pace, lasts: pace * 0.7, from: pitch, to: pitch, level: Math.min((i + 2) / 10, 1) },
    ]);
    return { voice: 'rasp', notes };
  },
  /** Three pulses to a chirp. */
  cricket(random) {
    const pitch = between(random, 4100, 4500);
    const pace = between(random, 0.38, 0.5);
    const notes = repeat(count(random, 4, 9), (i) =>
      [0, 1, 2].map((pulse) => ({
        at: i * pace + pulse * 0.034, lasts: 0.021, from: pitch, to: pitch * 0.985, level: 0.6 + 0.2 * pulse,
      })),
    );
    return { voice: 'whistle', notes };
  },
  /** The bird of the high huts: a short, sharp fall. */
  chough(random) {
    let at = 0;
    const notes = repeat(count(random, 1, 3), () => {
      const top = between(random, 3000, 3500);
      const lasts = between(random, 0.16, 0.24);
      const call = [
        { at, lasts: 0.05, from: top * 0.8, to: top, level: 0.7 },
        { at: at + 0.05, lasts, from: top, to: top * 0.62, level: 1 },
      ];
      at += lasts + between(random, 0.35, 0.9);
      return call;
    });
    return { voice: 'whistle', notes };
  },
  /** A long mew from high up. */
  buzzard(random) {
    const top = between(random, 2300, 2700);
    const lasts = between(random, 0.55, 0.8);
    return {
      voice: 'whistle',
      notes: [
        { at: 0, lasts: 0.1, from: top * 0.82, to: top, level: 0.8 },
        { at: 0.1, lasts, from: top, to: top * 0.68, level: 1 },
      ],
    };
  },
  /** Hoarse and in no hurry; the last one is dragged out and sinks. */
  crow(random) {
    const pitch = between(random, 400, 500);
    const many = count(random, 2, 4);
    let at = 0;
    const notes = repeat(many, (i) => {
      const last = i === many - 1;
      const lasts = last ? between(random, 0.6, 0.95) : between(random, 0.24, 0.36);
      const from = pitch * between(random, 0.97, 1.05);
      const note = { at, lasts, from, to: from * (last ? 0.68 : 0.88), level: last ? 0.85 : 1, rise: 0.035, fall: lasts * 0.45 };
      at += lasts + between(random, 0.1, 0.22);
      return [note];
    });
    return { voice: 'caw', notes };
  },
  /** Thin and high, from a speck in the sky: one long note that sinks a little, or two. */
  kite(random) {
    const top = between(random, 3300, 3900);
    let at = 0;
    const notes = repeat(count(random, 1, 2), (i) => {
      const lasts = between(random, 0.5, 0.9);
      const from = top * (i === 0 ? 1 : 0.93);
      const note = { at, lasts, from, to: from * between(random, 0.84, 0.92), level: 0.8, rise: 0.12, fall: 0.25 };
      at += lasts + between(random, 0.12, 0.3);
      return [note];
    });
    return { voice: 'whistle', notes };
  },
  /** Many small birds at once, chattering as they pass a long way off. */
  flock(random) {
    const many = count(random, 22, 40);
    let at = 0;
    const notes = repeat(many, (i) => {
      const lasts = between(random, 0.035, 0.08);
      const pitch = between(random, 2300, 3700);
      const near = Math.sin((Math.PI * (i + 1)) / (many + 1));
      const note = { at, lasts, from: pitch, to: pitch * between(random, 0.8, 1.25), level: near * between(random, 0.4, 1) };
      at += lasts + between(random, 0.01, 0.11);
      return [note];
    });
    return { voice: 'whistle', notes };
  },
  /** Breaks upward and drops, a few times, each less than the one before. */
  gull(random) {
    const pitch = between(random, 780, 960);
    let at = 0;
    const notes = repeat(count(random, 1, 4), (i) => {
      const lasts = between(random, 0.32, 0.55) * 0.9 ** i;
      const from = pitch * between(random, 0.95, 1.05);
      const note = { at, lasts, from, over: from * between(random, 1.4, 1.6), to: from * 0.92, level: 0.92 ** i, rise: 0.05, fall: lasts * 0.5 };
      at += lasts + between(random, 0.08, 0.25);
      return [note];
    });
    return { voice: 'cry', notes };
  },
  /** Something very small in the bushes: a thin reel that climbs. */
  heathbird(random) {
    const low = between(random, 4300, 4900);
    const pace = between(random, 0.055, 0.075);
    const many = count(random, 9, 18);
    const notes = repeat(many, (i) => {
      const pitch = low * (1 + (0.35 * i) / many) * (i % 2 === 0 ? 1 : between(random, 1.08, 1.16));
      return [{ at: i * pace, lasts: pace * 0.7, from: pitch, to: pitch * 0.93, level: Math.min((i + 2) / 6, 1) * between(random, 0.7, 1) }];
    });
    return { voice: 'whistle', notes };
  },
  /** A cow a long way off takes a few bites: her bell clonks, never quite in time. */
  cowbell(random) {
    const pitch = between(random, 1040, 1320);
    let at = 0;
    const notes = repeat(count(random, 4, 9), () => {
      const lasts = between(random, 0.22, 0.5);
      const from = pitch * between(random, 0.995, 1.005);
      const note = { at, lasts, from, to: from * 0.99, level: between(random, 0.35, 1), rise: 0.004, fall: lasts * 0.98 - 0.004 };
      at += lasts + between(random, 0, 0.25);
      return [note];
    });
    return { voice: 'whistle', notes };
  },
  /** Heat made audible: swells for seconds, holds, and stops as if switched off. */
  cicada(random) {
    const pitch = between(random, 4600, 5600);
    const lasts = between(random, 7, 13);
    return {
      voice: 'drone',
      notes: [{ at: 0, lasts, from: pitch * 0.94, to: pitch, level: 1, rise: lasts * between(random, 0.4, 0.6), fall: 0.35 }],
    };
  },
};

export const CALLERS = Object.keys(CALLS) as Caller[];

function repeat(times: number, make: (i: number) => Note[]): Note[] {
  return Array.from({ length: times }, (_, i) => make(i)).flat();
}

export const callOf = (caller: Caller, random: Random): Call => CALLS[caller](random);

/** Seconds from one call to the next: any, but never right away. On average `every`. */
export const pauseUntilNext = (every: number, random: Random): number =>
  every * (0.35 - 0.65 * Math.log(1 - 0.97 * random()));

/** A steady sound of moving air: noise around `hz`, the wider the smaller `q`. */
export interface Air {
  hz: number;
  q: number;
  level: number;
  /** Mostly `calm`, and now and then a gust of up to `peak` times the level. Without, it comes and goes gently. */
  gusts?: { calm: number; peak: number };
}

export interface Habitat {
  /** Loudness of all of it. */
  level: number;
  /** Leaves in the countryside, wind around rock up high, wind and dry grass on the plain. */
  air: readonly Air[];
  /** Waves, where there is a sea. */
  surf?: Swell;
  /** Average seconds between two calls, how loud from close by, and how near they come: 0 by the road, 1 as far as one can hear. */
  callers: readonly { caller: Caller; every: number; level: number; nearest?: number }[];
}

/** How the land answers a sound: see `surroundings`. */
export interface Answer {
  seconds: number;
  decay: number;
  echoes: readonly { at: number; level: number }[];
}

interface Landscape extends Record<Exclude<LookName, 'neutral'>, Habitat> {
  answer: Answer;
}

const LEAVES = { hz: 1500, q: 0.5 };
const RIDGE = { hz: 620, q: 2.2 };
const PLAIN = { hz: 420, q: 0.45, gusts: { calm: 0.6, peak: 3 } };
/** Off the water: fresher than inland, and it keeps blowing. */
const SEA_WIND = { hz: 400, q: 0.5, gusts: { calm: 0.8, peak: 2.2 } };
/** Next to nothing until a gust goes through it. */
const DRY_GRASS = { hz: 4300, q: 0.6, gusts: { calm: 0.12, peak: 4 } };

/** What there is to hear in each landscape. Another one needs an entry here, and its callers above. */
const LANDSCAPES: Record<BiomeName, Landscape> = {
  countryside: {
    answer: { seconds: 0.9, decay: 0.16, echoes: [] },
    morning: {
      level: 1,
      air: [{ ...LEAVES, level: 0.5 }],
      callers: [
        { caller: 'blackbird', every: 17, level: 0.9 },
        { caller: 'tit', every: 19, level: 0.6 },
        { caller: 'chaffinch', every: 23, level: 0.7 },
        { caller: 'sparrow', every: 21, level: 0.5 },
      ],
    },
    day: {
      level: 0.9,
      air: [{ ...LEAVES, level: 1 }],
      callers: [
        { caller: 'chaffinch', every: 27, level: 0.7 },
        { caller: 'tit', every: 33, level: 0.55 },
        { caller: 'sparrow', every: 24, level: 0.5 },
        { caller: 'grasshopper', every: 14, level: 0.4 },
      ],
    },
    golden: {
      level: 0.6,
      air: [{ ...LEAVES, hz: 1200, level: 0.6 }],
      callers: [
        { caller: 'blackbird', every: 26, level: 0.9 },
        { caller: 'cricket', every: 11, level: 0.35 },
      ],
    },
  },
  alpine: {
    answer: {
      seconds: 2.4, decay: 0.3, echoes: [{ at: 0.55, level: 0.5 }, { at: 1.05, level: 0.28 }, { at: 1.7, level: 0.12 }],
    },
    morning: {
      level: 0.9,
      air: [{ ...RIDGE, level: 0.8 }],
      callers: [{ caller: 'chough', every: 38, level: 0.8 }, { caller: 'buzzard', every: 100, level: 0.7 }, { caller: 'cowbell', every: 90, level: 0.4, nearest: 0.55 }],
    },
    day: {
      level: 1,
      air: [{ ...RIDGE, level: 1 }],
      callers: [{ caller: 'chough', every: 45, level: 0.8 }, { caller: 'buzzard', every: 75, level: 0.8 }, { caller: 'cowbell', every: 90, level: 0.4, nearest: 0.55 }],
    },
    golden: {
      level: 0.6,
      air: [{ ...RIDGE, hz: 520, level: 0.9 }],
      callers: [{ caller: 'chough', every: 85, level: 0.7 }, { caller: 'cowbell', every: 80, level: 0.4, nearest: 0.55 }],
    },
  },
  /** Wide and dry. Hardly anyone is about, and they are far off. */
  outback: {
    // Nothing stands near enough to answer but a dome of rock somewhere, faintly.
    answer: { seconds: 1.4, decay: 0.05, echoes: [{ at: 0.95, level: 0.06 }] },
    morning: {
      level: 0.75,
      air: [{ ...PLAIN, level: 0.6 }, { ...DRY_GRASS, level: 0.3 }],
      callers: [
        { caller: 'crow', every: 70, level: 0.9, nearest: 0.7 },
        { caller: 'kite', every: 130, level: 0.6, nearest: 0.75 },
        { caller: 'flock', every: 150, level: 0.7, nearest: 0.85 },
      ],
    },
    day: {
      level: 0.95,
      air: [{ ...PLAIN, level: 0.9 }, { ...DRY_GRASS, level: 0.5 }],
      callers: [
        { caller: 'cicada', every: 26, level: 0.6, nearest: 0.4 },
        { caller: 'crow', every: 85, level: 0.9, nearest: 0.7 },
        { caller: 'kite', every: 120, level: 0.6, nearest: 0.75 },
        { caller: 'flock', every: 170, level: 0.7, nearest: 0.85 },
      ],
    },
    golden: {
      level: 0.6,
      air: [{ ...PLAIN, hz: 360, level: 0.7 }, { ...DRY_GRASS, level: 0.35 }],
      callers: [
        { caller: 'cricket', every: 24, level: 0.4, nearest: 0.4 },
        { caller: 'crow', every: 160, level: 0.8, nearest: 0.8 },
      ],
    },
  },
  /** The sea is always there, and little else. */
  coast: {
    answer: { seconds: 0.6, decay: 0.09, echoes: [] },
    morning: {
      level: 0.8,
      air: [{ ...SEA_WIND, level: 0.35 }],
      surf: { level: 0.75, every: 7.5 },
      callers: [
        { caller: 'gull', every: 38, level: 0.4, nearest: 0.7 },
        { caller: 'heathbird', every: 48, level: 0.4, nearest: 0.45 },
      ],
    },
    day: {
      level: 0.95,
      air: [{ ...SEA_WIND, level: 0.6 }],
      surf: { level: 1, every: 6.5 },
      callers: [
        { caller: 'gull', every: 55, level: 0.4, nearest: 0.7 },
        { caller: 'heathbird', every: 65, level: 0.4, nearest: 0.45 },
      ],
    },
    golden: {
      level: 0.7,
      air: [{ ...SEA_WIND, hz: 340, level: 0.35 }],
      surf: { level: 0.65, every: 9 },
      callers: [
        { caller: 'cricket', every: 30, level: 0.35, nearest: 0.45 },
        { caller: 'gull', every: 240, level: 0.4, nearest: 0.8 },
      ],
    },
  },
};

/** `neutral` is a light to compare others with, not a time of day; it sounds like the day. */
export const habitat = (landscape: BiomeName, look: LookName): Habitat =>
  LANDSCAPES[landscape][look === 'neutral' ? 'day' : look];

export const answerOf = (landscape: BiomeName): Answer => LANDSCAPES[landscape].answer;
