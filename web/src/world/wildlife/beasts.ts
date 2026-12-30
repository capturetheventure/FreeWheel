import { Box3, IcosahedronGeometry, Vector3, type BufferGeometry } from 'three/webgpu';
import { cone, ellipsoid, type Group, type Primitive, type Solid } from '../../rider/figure/solid';
import { smoothstep } from '../noise';
import { growSkin, type Marks } from './skin';

/**
 * Animals that stay where they are: cows, sheep and emus. They need far fewer bones than
 * a kangaroo, as only neck, head and tail move, but the same skin and the same shader.
 * `x` is to the animal's left, `y` up, `z` forward, metres of a grown one.
 */
export type BeastName = 'cow' | 'sheep' | 'emu';

/** Both halves of the neck, and four legs: two of them left out for a bird. Horns move with the head, the udder with the trunk. */
const BONE = { trunk: 0, neck: 1, throat: 2, head: 3, tail: 4, legs: 5, horns: 9, udder: 10 } as const;
export const BEAST_BONES = 11;

/** How one holds itself: radians each part is turned by from how it is modelled, head up being more. */
export interface Hold {
  trunk: number;
  neck: number;
  throat: number;
  head: number;
  /** How far it has lain down, 0 to 1: its legs disappear under it. */
  down: number;
}

type Place = readonly [z: number, y: number];

export interface Beast {
  flesh(thinnest: number): Solid;
  bounds: Box3;
  /** Where each part turns: trunk, both halves of the neck, head, tail; then the legs. */
  joints: { trunk: Place; neck: Place; throat: Place; head: Place; tail: Place; legs: readonly Place[] };
  marks(bone: number, p: Vector3, n: Vector3): Marks;
  eye: { x: number; y: number; z: number; radius: number };
  /** Cells and thinnest parts, near and far. */
  near: readonly [cell: number, thinnest: number];
  far: readonly [cell: number, thinnest: number];
  holds: { feeding: Hold; up: Hold };
  /** How far the trunk sinks when it lies down, if it ever does. */
  lies?: number;
  /** Room each has to itself, metres. */
  elbow: number;
}

const deg = Math.PI / 180;
const v = (z: number, y: number, x = 0) => new Vector3(x, y, z);
const AXES: [Vector3, Vector3, Vector3] = [new Vector3(0, 0, 1), new Vector3(0, 1, 0), new Vector3(1, 0, 0)];
/** The same, leaning by so many degrees: nose up. */
const leaning = (angle: number): [Vector3, Vector3, Vector3] => {
  const [c, s] = [Math.cos(angle * deg), Math.sin(angle * deg)];
  return [new Vector3(0, s, c), new Vector3(0, c, -s), new Vector3(1, 0, 0)];
};
const part = (bone: number, primitive: Primitive) => ({ bone, primitive });
const both = (make: (side: 1 | -1, k: number) => ReturnType<typeof part>[]) => [...make(1, 0), ...make(-1, 1)];
const nothing: Marks = [0, 0, 0, 0, 0, 0, 0];

const COW: Beast = {
  bounds: new Box3(new Vector3(-0.46, -0.08, -1.3), new Vector3(0.46, 1.66, 1.75)),
  joints: { trunk: [-0.2, 0.95], neck: [0.6, 1.16], throat: [0.86, 1.18], head: [1.14, 1.2], tail: [-1, 1.27], legs: [[0.48, 0.82], [0.48, 0.82], [-0.72, 0.9], [-0.72, 0.9]] },
  flesh(thinnest) {
    const r = (radius: number) => Math.max(radius, thinnest);
    const trunk: Group = {
      name: 'trunk', softness: 0.16, join: 0.05,
      parts: [
        part(BONE.trunk, ellipsoid(v(0.36, 0.98), AXES, [0.46, 0.38, 0.27])),
        part(BONE.trunk, ellipsoid(v(-0.16, 0.92), AXES, [0.66, 0.4, 0.35])),
        part(BONE.trunk, ellipsoid(v(-0.72, 1.06), AXES, [0.36, 0.3, 0.26])),
        // A straight back, and the bones of the hips.
        part(BONE.trunk, cone(v(0.42, 1.3), v(-0.9, 1.3), 0.07, 0.08)),
        part(BONE.trunk, cone(v(-0.62, 1.26, 0.2), v(-0.62, 1.26, -0.2), 0.07, 0.07)),
        part(BONE.neck, cone(v(0.5, 1.1), v(0.86, 1.18), 0.25, 0.17)),
        part(BONE.throat, cone(v(0.86, 1.18), v(1.14, 1.22), 0.17, 0.12)),
      ],
    };
    const head: Group = {
      name: 'head', softness: 0.05, join: 0.05,
      parts: [
        part(BONE.head, ellipsoid(v(1.2, 1.2), leaning(-35), [0.17, 0.12, 0.115])),
        part(BONE.head, cone(v(1.24, 1.17), v(1.52, 0.97), 0.1, 0.078)),
        part(BONE.head, ellipsoid(v(1.54, 0.955), leaning(-35), [0.075, 0.08, 0.088])),
        ...both((side) => [part(BONE.head, cone(v(1.12, 1.25, 0.1 * side), v(1.08, 1.23, 0.28 * side), r(0.045), r(0.03)))]),
      ],
    };
    const horns: Group = {
      name: 'horns', softness: 0.02, join: 0.015,
      parts: both((side) => [
        part(BONE.horns, cone(v(1.13, 1.31, 0.07 * side), v(1.14, 1.38, 0.2 * side), r(0.03), r(0.024))),
        part(BONE.horns, cone(v(1.14, 1.38, 0.2 * side), v(1.18, 1.5, 0.23 * side), r(0.024), r(0.01))),
      ]),
    };
    const legs: Group = {
      name: 'legs', softness: 0.06, join: 0.09,
      parts: both((side, k) => {
        const [front, hind] = [BONE.legs + k, BONE.legs + 2 + k];
        return [
          part(front, cone(v(0.46, 0.86, 0.15 * side), v(0.5, 0.46, 0.16 * side), 0.14, 0.066)),
          part(front, cone(v(0.5, 0.46, 0.16 * side), v(0.48, 0.1, 0.16 * side), 0.062, r(0.045))),
          part(front, cone(v(0.49, 0.09, 0.16 * side), v(0.52, 0.03, 0.16 * side), r(0.055), r(0.062))),
          part(hind, cone(v(-0.72, 0.98, 0.14 * side), v(-0.68, 0.64, 0.17 * side), 0.21, 0.12)),
          part(hind, cone(v(-0.68, 0.64, 0.17 * side), v(-0.86, 0.47, 0.17 * side), 0.11, 0.062)),
          part(hind, cone(v(-0.86, 0.47, 0.17 * side), v(-0.8, 0.1, 0.17 * side), 0.058, r(0.045))),
          part(hind, cone(v(-0.79, 0.09, 0.17 * side), v(-0.76, 0.03, 0.17 * side), r(0.055), r(0.062))),
        ];
      }),
    };
    const rest: Group = {
      name: 'rest', softness: 0.03, join: 0.04,
      parts: [
        part(BONE.tail, cone(v(-1, 1.27), v(-1.1, 1.1), r(0.045), r(0.03))),
        part(BONE.tail, cone(v(-1.1, 1.1), v(-1.13, 0.62), r(0.03), r(0.022))),
        part(BONE.tail, cone(v(-1.13, 0.62), v(-1.13, 0.4), r(0.045), r(0.02))),
        part(BONE.udder, ellipsoid(v(-0.5, 0.58), AXES, [0.19, 0.15, 0.14])),
      ],
    };
    return { groups: [trunk, legs, rest, head, horns] };
  },
  marks(bone, p) {
    switch (bone) {
      case BONE.head: {
        const muzzle = smoothstep(1.42, 1.5, p.z);
        return [0, 0.75 * muzzle, 0, smoothstep(1.16, 1.24, p.z) * (1 - muzzle), 0, 0.3 * muzzle, 1];
      }
      case BONE.throat: return [0, 0, 0, 0.7, 0, 0, smoothstep(0.86, 1.12, p.z)];
      case BONE.horns: return [0, 0, 1, 0, 0, 0.3, 1];
      case BONE.udder: return [0, 0, 1, 0, 0, 0, 0];
      case BONE.tail: return [0, 0, 0, 0, smoothstep(0.66, 0.56, p.y), 0, 0];
      case BONE.trunk: return [smoothstep(0.72, 0.56, p.y), 0, 0, 0, 0, 0, 0];
      case BONE.neck: return [0, 0, 0, 0.6 * smoothstep(0.5, 0.85, p.z), 0, 0, 0];
      default: return [0.9 * smoothstep(0.52, 0.36, p.y), smoothstep(0.1, 0.075, p.y), 0, 0, 0, 0, 0];
    }
  },
  eye: { x: 0.112, y: 1.215, z: 1.24, radius: 0.02 },
  near: [0.05, 0.034],
  far: [0.075, 0.044],
  holds: {
    feeding: { trunk: -4 * deg, neck: -70 * deg, throat: -82 * deg, head: -38 * deg, down: 0 },
    up: { trunk: 0, neck: 14 * deg, throat: 24 * deg, head: 14 * deg, down: 0 },
  },
  lies: 0.63,
  elbow: 3.3,
};

const SHEEP: Beast = {
  bounds: new Box3(new Vector3(-0.32, -0.08, -0.75), new Vector3(0.32, 1.02, 0.92)),
  joints: { trunk: [-0.1, 0.55], neck: [0.32, 0.64], throat: [0.44, 0.68], head: [0.56, 0.74], tail: [-0.5, 0.68], legs: [[0.24, 0.42], [0.24, 0.42], [-0.32, 0.44], [-0.32, 0.44]] },
  flesh(thinnest) {
    const r = (radius: number) => Math.max(radius, thinnest);
    const fleece: Group = {
      name: 'trunk', softness: 0.09, join: 0.03,
      parts: [
        part(BONE.trunk, ellipsoid(v(0.16, 0.56), AXES, [0.3, 0.235, 0.205])),
        part(BONE.trunk, ellipsoid(v(-0.12, 0.55), AXES, [0.36, 0.245, 0.235])),
        part(BONE.trunk, ellipsoid(v(-0.36, 0.57), AXES, [0.21, 0.215, 0.195])),
        part(BONE.neck, cone(v(0.28, 0.62), v(0.44, 0.69), 0.17, 0.12)),
        part(BONE.throat, cone(v(0.44, 0.69), v(0.55, 0.76), 0.12, 0.085)),
        part(BONE.tail, cone(v(-0.5, 0.66), v(-0.6, 0.46), 0.05, r(0.035))),
      ],
    };
    const head: Group = {
      name: 'head', softness: 0.025, join: 0.02,
      parts: [
        part(BONE.head, ellipsoid(v(0.6, 0.77), leaning(-35), [0.09, 0.066, 0.062])),
        part(BONE.head, cone(v(0.63, 0.75), v(0.765, 0.65), 0.052, 0.036)),
        ...both((side) => [part(BONE.head, cone(v(0.56, 0.79, 0.05 * side), v(0.545, 0.77, 0.15 * side), r(0.024), r(0.014)))]),
      ],
    };
    const legs: Group = {
      name: 'legs', softness: 0.03, join: 0.03,
      parts: both((side, k) => [
        part(BONE.legs + k, cone(v(0.24, 0.42, 0.1 * side), v(0.24, 0.025, 0.1 * side), 0.05, r(0.025))),
        part(BONE.legs + 2 + k, cone(v(-0.34, 0.46, 0.1 * side), v(-0.4, 0.26, 0.11 * side), 0.075, r(0.032))),
        part(BONE.legs + 2 + k, cone(v(-0.4, 0.26, 0.11 * side), v(-0.37, 0.025, 0.11 * side), r(0.032), r(0.025))),
      ]),
    };
    return { groups: [fleece, legs, head] };
  },
  marks(bone, p) {
    // Face and legs have no wool.
    if (bone === BONE.head) return [0, 0, 0, smoothstep(0.55, 0.6, p.z), 0, 0, 1];
    if (bone === BONE.throat) return [0, 0, 0, 0, 0, 0, smoothstep(0.44, 0.55, p.z)];
    return bone >= BONE.legs ? [0, smoothstep(0.05, 0.035, p.y), 0, smoothstep(0.38, 0.32, p.y), 0, 0, 0] : nothing;
  },
  eye: { x: 0.056, y: 0.785, z: 0.625, radius: 0.012 },
  near: [0.03, 0.02],
  far: [0.046, 0.028],
  holds: {
    feeding: { trunk: -6 * deg, neck: -70 * deg, throat: -84 * deg, head: -34 * deg, down: 0 },
    up: { trunk: 0, neck: 12 * deg, throat: 20 * deg, head: 14 * deg, down: 0 },
  },
  lies: 0.35,
  elbow: 1.5,
};

const EMU: Beast = {
  bounds: new Box3(new Vector3(-0.36, -0.08, -0.8), new Vector3(0.36, 1.6, 1.3)),
  joints: { trunk: [0, 0.95], neck: [0.36, 1.1], throat: [0.66, 1.21], head: [0.98, 1.24], tail: [-0.5, 1], legs: [[0, 0.88], [0, 0.88], [0, 0.88], [0, 0.88]] },
  flesh(thinnest) {
    const r = (radius: number) => Math.max(radius, thinnest);
    const trunk: Group = {
      name: 'trunk', softness: 0.12, join: 0.04,
      parts: [
        part(BONE.trunk, ellipsoid(v(0.02, 1), leaning(6), [0.46, 0.27, 0.25])),
        part(BONE.trunk, ellipsoid(v(-0.26, 0.96), leaning(24), [0.36, 0.25, 0.22])),
        // Its feathers hang down behind like a skirt.
        part(BONE.trunk, cone(v(-0.4, 0.98), v(-0.6, 0.72), 0.17, r(0.05))),
        part(BONE.neck, cone(v(0.3, 1.06), v(0.66, 1.21), 0.13, 0.06)),
        part(BONE.throat, cone(v(0.66, 1.21), v(0.98, 1.24), 0.058, r(0.036))),
      ],
    };
    const head: Group = {
      name: 'head', softness: 0.02, join: 0.02,
      parts: [
        part(BONE.head, ellipsoid(v(1.02, 1.235), leaning(-30), [0.062, 0.046, 0.042])),
        part(BONE.head, cone(v(1.05, 1.21), v(1.15, 1.15), r(0.026), r(0.01))),
      ],
    };
    const legs: Group = {
      name: 'legs', softness: 0.03, join: 0.06,
      parts: both((side, k) => {
        const x = 0.12 * side;
        return [
          part(BONE.legs + k, cone(v(0, 0.86, x), v(0.08, 0.66, x), 0.13, 0.07)),
          part(BONE.legs + k, cone(v(0.08, 0.66, x), v(-0.06, 0.4, x), 0.06, r(0.028))),
          part(BONE.legs + k, cone(v(-0.06, 0.4, x), v(0.02, 0.04, x), r(0.028), r(0.024))),
          ...[-0.05, 0, 0.05].map((out) => part(BONE.legs + k, cone(v(0.01, 0.03, x), v(out === 0 ? 0.18 : 0.13, 0.015, x + out * 1.3), r(0.022), r(0.014)))),
        ];
      }),
    };
    return { groups: [trunk, legs, head] };
  },
  marks(bone, p) {
    if (bone === BONE.head) return [0, 1, 0, 0, 0, 0.15, 1];
    if (bone === BONE.throat) return [0, smoothstep(0.86, 1, p.z), smoothstep(0.66, 0.8, p.z) * smoothstep(0.98, 0.9, p.z), 0, 0, 0, smoothstep(0.6, 0.96, p.z)];
    return bone >= BONE.legs ? [0, 0, 0, smoothstep(0.62, 0.52, p.y), 0, 0, 0] : nothing;
  },
  eye: { x: 0.036, y: 1.245, z: 1.04, radius: 0.012 },
  near: [0.033, 0.021],
  far: [0.055, 0.032],
  holds: {
    feeding: { trunk: -16 * deg, neck: -76 * deg, throat: -78 * deg, head: -50 * deg, down: 0 },
    up: { trunk: 3 * deg, neck: 46 * deg, throat: 82 * deg, head: 26 * deg, down: 0 },
  },
  elbow: 2.6,
};

export const BEASTS: Readonly<Record<BeastName, Beast>> = { cow: COW, sheep: SHEEP, emu: EMU };

const { trunk, neck, throat, head, tail, horns, udder } = BONE;
const LEGS = [0, 1, 2, 3].map((k) => BONE.legs + k);
/** Which bones may move a point that belongs to one, and over how much of the body one takes over from the next. */
const JOINTED: { nextTo: readonly number[]; handover: number }[] = [
  { nextTo: [neck, tail, ...LEGS], handover: 0.16 }, { nextTo: [trunk, throat], handover: 0.16 }, { nextTo: [neck, head], handover: 0.1 },
  { nextTo: [throat], handover: 0.07 }, { nextTo: [trunk], handover: 0.05 }, ...LEGS.map(() => ({ nextTo: [trunk], handover: 0.12 })),
  { nextTo: [], handover: 0.01 }, { nextTo: [], handover: 0.01 },
];

const grown = new Map<Beast, { near?: BufferGeometry; far?: BufferGeometry }>();

/** A body for one world to use and dispose of. They are the same in all worlds, so each is grown only once. */
export function* bodyOf(beast: Beast, fine: boolean): Generator<void, BufferGeometry> {
  const kept = grown.get(beast) ?? {};
  grown.set(beast, kept);
  return (kept[fine ? 'near' : 'far'] ??= yield* growingBeast(beast, fine)).clone();
}

/** The body of one, near or far. Takes some hundredths of a second, so it can be interrupted. */
export function* growingBeast({ flesh, bounds, marks, eye, near, far }: Beast, fine: boolean): Generator<void, BufferGeometry> {
  const [cell, thinnest] = fine ? near : far;
  const skin = yield* growSkin({ solid: flesh(thinnest), bounds, cell, bones: JOINTED, marks });
  if (fine) {
    const ball = new IcosahedronGeometry(1, 1).getAttribute('position');
    const normals = Array.from({ length: ball.count }, (_, i) => new Vector3().fromBufferAttribute(ball, i));
    for (const side of [1, -1]) {
      const middle = new Vector3(eye.x * side, eye.y, eye.z);
      skin.rigid(normals.map((n) => n.clone().multiplyScalar(eye.radius).add(middle)), normals, normals.map((_, i) => i), head, () => [0, 1, 0, 0], [1, 0, 1, 1]);
    }
  }
  return skin.build();
}

const FOLDED = [-88 * deg, -84 * deg, 86 * deg, 82 * deg];
const at = { z: 0, y: 0 };

/**
 * For each bone the turn and the shift in the plane that bring it from how it is
 * modelled to how the animal holds itself: cosine, sine, z, y. `stance` turns each
 * leg a little, as nobody stands like a table; `swish` is for the tail.
 */
export function writeHold(beast: Beast, hold: Hold, stance: readonly number[], swish: number, out: Float32Array, first: number): void {
  const { joints } = beast;
  const sunk = hold.down * (beast.lies ?? 0);
  const put = (bone: number, [z, y]: Place, turn: number, toZ: number, toY: number) => {
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    out.set([c, s, toZ - c * z + s * y, toY - s * z - c * y], first + bone * 4);
  };
  /** Where a place goes that belongs to a part which turns about a joint of its own. */
  const carried = ([z, y]: Place, [jz, jy]: Place, turn: number, toZ: number, toY: number) => {
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    at.z = toZ + c * (z - jz) - s * (y - jy);
    at.y = toY + s * (z - jz) + c * (y - jy);
  };
  const [tz, ty] = [joints.trunk[0], joints.trunk[1] - sunk];
  put(trunk, joints.trunk, hold.trunk, tz, ty);
  put(udder, joints.trunk, hold.trunk, tz, ty);
  carried(joints.tail, joints.trunk, hold.trunk, tz, ty);
  put(tail, joints.tail, hold.trunk + swish + 0.5 * hold.down, at.z, at.y);
  joints.legs.forEach((joint, k) => {
    carried(joint, joints.trunk, hold.trunk, tz, ty);
    put(BONE.legs + k, joint, stance[k]! * (1 - hold.down) + FOLDED[k]! * hold.down, at.z, at.y);
  });
  carried(joints.neck, joints.trunk, hold.trunk, tz, ty);
  let [z, y] = [at.z, at.y];
  put(neck, joints.neck, hold.neck, z, y);
  carried(joints.throat, joints.neck, hold.neck, z, y);
  [z, y] = [at.z, at.y];
  put(throat, joints.throat, hold.throat, z, y);
  carried(joints.head, joints.throat, hold.throat, z, y);
  put(head, joints.head, hold.head, at.z, at.y);
  put(horns, joints.head, hold.head, at.z, at.y);
}
