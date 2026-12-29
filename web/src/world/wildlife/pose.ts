import { clamp, mix, smoothstep } from '../noise';

/**
 * How a kangaroo holds itself. Both hind legs do the same when it hops and very
 * nearly so when it stands, so all of it happens in one plane: `z` points
 * forward, `y` up, and angles go from forward to up. Metres of a large male.
 *
 * Proportions and angles are read off photographs; how long feet stay on the ground
 * and how often a second they get there is measured: Dawson & Taylor 1973,
 * Kram & Dawson 1998.
 */

export const BONES = [
  'pelvis', 'chest', 'neck', 'head', 'ears', 'thigh', 'shank', 'foot', 'toes', 'arm', 'forearm', 'paw', 'tail1', 'tail2', 'tail3', 'tail4',
] as const;
export type BoneName = (typeof BONES)[number];

export const LENGTH = {
  pelvis: 0.25, chest: 0.27, neck: 0.2, thigh: 0.27, shank: 0.43, foot: 0.27, toes: 0.12, arm: 0.17, forearm: 0.2, paw: 0.1, tail: 0.265,
} as const;
/** Half the thickness of the tail where each of its parts ends, which is how high it lies on the ground. */
const TAIL_LIES = [0.06, 0.042, 0.03, 0.018] as const;
/** Height of the ball of the foot above the ground when it stands on it. */
export const SOLE = 0.024;

/** Everything that has to be decided for a pose. Two of them can be mixed. */
export interface Stance {
  /** The hip joint above the ground, and how far ahead of the animal's own place. */
  hip: number;
  ahead: number;
  /** Back, in two halves. */
  pelvis: number;
  chest: number;
  neck: number;
  /** From the back of the head to the nose. */
  head: number;
  /** Ears against the head: 0 upright on it, more is laid back. */
  ears: number;
  /** Ball of the foot, on the ground at `ballY` 0, and the direction of foot and toes. */
  ballZ: number;
  ballY: number;
  foot: number;
  toes: number;
  /** Paws from the shoulder when they hang; on the ground where they are `down`. */
  pawZ: number;
  pawY: number;
  paw: number;
  down: number;
  /** Ahead of the animal's place, if they are on the ground. */
  downZ: number;
  tail1: number;
  tail2: number;
  tail3: number;
  tail4: number;
}

const deg = Math.PI / 180;

/** Leaning forward at ease, the tail on the ground behind. */
export const STANDING: Stance = {
  hip: 0.63, ahead: -0.06, pelvis: 50 * deg, chest: 44 * deg, neck: 68 * deg, head: -14 * deg, ears: 0,
  ballZ: 0.17, ballY: 0, foot: -9 * deg, toes: 0, pawZ: 0.13, pawY: -0.27, paw: -80 * deg, down: 0, downZ: 0.4,
  tail1: 231 * deg, tail2: 224 * deg, tail3: 206 * deg, tail4: 186 * deg,
};
/** Drawn up to look around. */
export const UPRIGHT: Stance = {
  ...STANDING, hip: 0.67, ahead: -0.05, pelvis: 72 * deg, chest: 70 * deg, neck: 82 * deg, head: -8 * deg, ears: -6 * deg,
  pawZ: 0.11, pawY: -0.28, paw: -70 * deg, tail1: 243 * deg, tail2: 224 * deg, tail3: 203 * deg,
};
/** On all fours with the nose in the grass; the rump is what is highest. */
export const GRAZING: Stance = {
  ...STANDING, hip: 0.56, ahead: -0.1, pelvis: 6 * deg, chest: -40 * deg, neck: -46 * deg, head: -70 * deg, ears: 24 * deg,
  ballZ: 0.15, paw: -30 * deg, down: 1, downZ: 0.36, tail1: 224 * deg, tail2: 226 * deg, tail3: 210 * deg,
};
/** The same with the head up, chewing. */
export const CHEWING: Stance = {
  ...GRAZING, pelvis: 10 * deg, chest: -28 * deg, neck: 34 * deg, head: -20 * deg, ears: 4 * deg, downZ: 0.38,
};
/** The moment before the first leap. */
export const CROUCHED: Stance = {
  ...STANDING, hip: 0.5, ahead: -0.02, pelvis: 30 * deg, chest: 24 * deg, neck: 52 * deg, head: -14 * deg, ears: 10 * deg, foot: -12 * deg,
  pawZ: 0.17, pawY: -0.22, paw: -60 * deg,
};

const KEYS = Object.keys(STANDING) as (keyof Stance)[];

/** `out` becomes so much of `b` and the rest of `a`. */
export function mixStances(a: Stance, b: Stance, t: number, out: Stance): Stance {
  for (const key of KEYS) out[key] = mix(a[key], b[key], t);
  return out;
}

// --- Hopping ----------------------------------------------------------------------

/** Hops a second. It hardly changes: who hops faster hops further. */
export const RATE = 2.25;
/** Seconds the feet stay on the ground. */
export const contactTime = (speed: number): number => 0.342 * Math.max(speed, 1.4) ** -0.477;
/** Share of a hop for which they do. */
export const contactShare = (speed: number): number => contactTime(speed) * RATE;
/** How far ahead of the animal's place the feet come down: a little less than half of what it moves over them. */
export const landsAhead = (speed: number): number => mix(0.17, 0.03, smoothstep(0, 3, speed)) + 0.44 * speed * contactTime(speed);

const GRAVITY = 9.81;

/** The feet through the air, from the last push to the next landing: when, how far ahead and how high of the hip, and the foot's direction. */
const SWING = [
  // Pulled up behind, folded under the body, then stretched out to land.
  { t: 0.24, z: -0.5, y: -0.52, foot: -136, toes: -158 },
  { t: 0.5, z: -0.14, y: -0.5, foot: -90, toes: -100 },
  { t: 0.76, z: 0.3, y: -0.56, foot: -36, toes: -26 },
] as const;

/**
 * The stance at a moment of a hop. `phase` is 0 when the feet land and 1 when they
 * land again; `planted` is where they are on the ground, or were last, relative to
 * the animal's place.
 */
export function hopping(phase: number, speed: number, planted: number, out: Stance): Stance {
  const share = contactShare(speed);
  const onGround = phase < share;
  const fast = smoothstep(1.5, 7, speed);
  const air = (1 - share) / RATE;
  const rise = (GRAVITY * air) / 2;
  // Thrown up and falling, then caught by the legs: the same speed at both ends.
  const base = mix(0.62, 0.67, fast);
  let up: number;
  if (onGround) up = -(rise * (share / RATE) / Math.PI) * Math.sin((Math.PI * phase) / share);
  else {
    const t = ((phase - share) / (1 - share)) * air;
    up = rise * t - (GRAVITY * t * t) / 2;
  }
  out.hip = base + up;
  out.ahead = 0;
  // The legs swing forward in the air, so the rest of the body turns the other way: nose down, tail up.
  const swing = Math.cos(2 * Math.PI * (phase - share));
  out.pelvis = mix(44, 27, fast) * deg + 7 * deg * swing;
  out.chest = mix(38, 21, fast) * deg + 5 * deg * swing;
  out.neck = mix(56, 40, fast) * deg - 3 * deg * swing;
  out.head = -15 * deg;
  out.ears = mix(8, 34, fast) * deg;
  const tail = (lag: number) => Math.cos(2 * Math.PI * (phase - share - lag));
  const whip = mix(0.5, 1, fast);
  out.tail1 = mix(206, 193, fast) * deg + 13 * deg * whip * tail(0.02);
  out.tail2 = mix(203, 186, fast) * deg + 16 * deg * whip * tail(0.1);
  out.tail3 = mix(196, 180, fast) * deg + 19 * deg * whip * tail(0.19);
  out.tail4 = mix(190, 175, fast) * deg + 22 * deg * whip * tail(0.28);
  out.down = 0;
  out.downZ = 0.4;
  out.pawZ = 0.15 + 0.03 * swing;
  out.pawY = -0.2 - 0.02 * swing;
  out.paw = -52 * deg;

  if (onGround) {
    const s = phase / share;
    out.ballZ = planted;
    out.ballY = 0;
    // The heel all but comes down, then the foot rolls off over its toes.
    out.foot = mix(mix(-14, -9, Math.min(s / 0.35, 1)), mix(-52, -104, fast), smoothstep(0.35, 1.02, s)) * deg;
    out.toes = 0;
    return out;
  }
  const t = (phase - share) / (1 - share);
  const last = { t: 0, z: planted, y: -base, foot: mix(-52, -104, fast), toes: 0 };
  const next = { t: 1, z: landsAhead(speed), y: -base, foot: -14, toes: 0 };
  const reach = mix(0.45, 1, fast);
  const keys = [last, ...SWING.map((k) => ({ ...k, z: k.z * reach, foot: mix(mix(last.foot, next.foot, k.t), k.foot, reach), toes: mix(-30, k.toes, reach) })), next];
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1]!.t) i++;
  const at = (n: number) => keys[clamp(n, 0, keys.length - 1)]!;
  const f = clamp((t - at(i).t) / (at(i + 1).t - at(i).t), 0, 1);
  const through = (key: 'z' | 'y' | 'foot' | 'toes') => catmull(at(i - 1)[key], at(i)[key], at(i + 1)[key], at(i + 2)[key], f);
  out.ballZ = through('z');
  // Follows the hip, except where it leaves and meets the ground.
  const free = smoothstep(0, 0.25, t) * smoothstep(1, 0.75, t);
  out.ballY = Math.max(base + through('y') + up * free, 0);
  out.foot = through('foot') * deg;
  out.toes = through('toes') * deg;
  return out;
}

function catmull(a: number, b: number, c: number, d: number, t: number): number {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

// --- From a stance to bones ---------------------------------------------------------

/** Where a bone begins and which way it points. */
export interface Joint {
  z: number;
  y: number;
  angle: number;
}
export type Skeleton = Record<BoneName, Joint>;

export const createSkeleton = (): Skeleton =>
  Object.fromEntries(BONES.map((name) => [name, { z: 0, y: 0, angle: 0 }])) as Skeleton;

/** Puts `child` at a place in its parent's own directions: so far along it, and so far to its upper side. */
function hang(parent: Joint, along: number, over: number, child: Joint, angle: number): void {
  const [c, s] = [Math.cos(parent.angle), Math.sin(parent.angle)];
  child.z = parent.z + c * along - s * over;
  child.y = parent.y + s * along + c * over;
  child.angle = angle;
}

/** Two bones from a joint to a point. `bend` is 1 if the joint between them lies to the left of the way there. */
function reach(from: Joint, z: number, y: number, first: number, second: number, bend: 1 | -1, a: Joint, b: Joint): void {
  const [dz, dy] = [z - from.z, y - from.y];
  const d = clamp(Math.hypot(dz, dy), Math.abs(first - second) + 0.02, (first + second) * 0.995);
  const towards = Math.atan2(dy, dz);
  const inner = Math.acos(clamp((first * first + d * d - second * second) / (2 * first * d), -1, 1));
  a.z = from.z;
  a.y = from.y;
  a.angle = towards + bend * inner;
  b.z = a.z + Math.cos(a.angle) * first;
  b.y = a.y + Math.sin(a.angle) * first;
  b.angle = Math.atan2(from.y + Math.sin(towards) * d - b.y, from.z + Math.cos(towards) * d - b.z);
}

const socket: Joint = { z: 0, y: 0, angle: 0 };

export function solve(stance: Stance, out: Skeleton): Skeleton {
  const { pelvis, chest, neck, head, foot, toes, paw } = out;
  pelvis.z = stance.ahead;
  pelvis.y = stance.hip;
  pelvis.angle = stance.pelvis;
  hang(pelvis, LENGTH.pelvis, 0.035, chest, stance.chest);
  hang(chest, LENGTH.chest, 0.03, neck, stance.neck);
  hang(neck, LENGTH.neck, 0, head, stance.head);
  hang(head, 0.005, 0.045, out.ears, stance.head + stance.ears);

  // From the ground up: ball of the foot, heel, knee.
  foot.angle = stance.foot;
  foot.z = stance.ballZ - Math.cos(stance.foot) * LENGTH.foot;
  foot.y = stance.ballY + SOLE - Math.sin(stance.foot) * LENGTH.foot;
  reach(pelvis, foot.z, foot.y, LENGTH.thigh, LENGTH.shank, 1, out.thigh, out.shank);
  // If the legs are too short for that, the foot comes along.
  foot.z = out.shank.z + Math.cos(out.shank.angle) * LENGTH.shank;
  foot.y = out.shank.y + Math.sin(out.shank.angle) * LENGTH.shank;
  hang(foot, LENGTH.foot, 0, toes, stance.toes);

  hang(chest, 0.2, -0.07, socket, 0);
  const pawZ = mix(socket.z + stance.pawZ, stance.downZ, stance.down);
  const pawY = mix(socket.y + stance.pawY, 0.03, stance.down);
  reach(socket, pawZ, pawY, LENGTH.arm, LENGTH.forearm, -1, out.arm, out.forearm);
  hang(out.forearm, LENGTH.forearm, 0, paw, stance.paw);

  // The tail bends where it would go into the ground.
  let parent: Joint = pelvis;
  for (let i = 0; i < 4; i++) {
    const part = out[`tail${(i + 1) as 1 | 2 | 3 | 4}`];
    hang(parent, i === 0 ? -0.1 : LENGTH.tail, i === 0 ? 0.03 : 0, part, stance[`tail${(i + 1) as 1 | 2 | 3 | 4}`]);
    const lowest = TAIL_LIES[i]!;
    if (part.y + Math.sin(part.angle) * LENGTH.tail < lowest) part.angle = Math.PI - Math.asin(clamp((lowest - part.y) / LENGTH.tail, -1, 1));
    parent = part;
  }
  return out;
}

/** The stance the body is modelled in: every joint about half way between how far it bends either way. */
export const MODELLED: Stance = {
  ...STANDING, hip: 0.68, ahead: 0, pelvis: 32 * deg, chest: 24 * deg, neck: 46 * deg, head: -16 * deg, ears: 0, ballZ: 0.06, foot: -34 * deg,
  toes: -12 * deg, pawZ: 0.16, pawY: -0.28, paw: -62 * deg, tail1: 204 * deg, tail2: 200 * deg, tail3: 192 * deg, tail4: 186 * deg,
};

/** For each bone the turn and the shift, in the plane, that take it from one skeleton to another: cosine, sine, z, y. */
export function writeBones(from: Skeleton, to: Skeleton, out: Float32Array, at: number): void {
  for (const name of BONES) {
    const [a, b] = [from[name], to[name]];
    const c = Math.cos(b.angle - a.angle);
    const s = Math.sin(b.angle - a.angle);
    out[at++] = c;
    out[at++] = s;
    out[at++] = b.z - c * a.z + s * a.y;
    out[at++] = b.y - s * a.z - c * a.y;
  }
}
