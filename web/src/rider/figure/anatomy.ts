import { Box3, Matrix4, Vector3, type Quaternion } from 'three/webgpu';
import type { BodyMeasurements } from '../rig/body';
import { BONES, type BoneName, type Pose } from '../rig/pose';
import { blend, cone, ellipsoid, solidDistance, type Group, type Primitive, type Solid } from './solid';

/**
 * The shapes a rider is made of, placed on the rest pose. All sizes are in
 * metres for a rider of 1.80 m and are scaled to the body.
 *
 * Shapes are written in each bone's own directions: `out` away from the
 * middle of the body, `along` the bone, and `front` its local +z (see
 * rig/pose.ts: the face, the kneecap, the point of the elbow, the back of the
 * hand, the top of the foot).
 */

type Point = [out: number, along: number, front: number];

const boneIndex = (name: BoneName) => BONES.indexOf(name);

class Limb {
  private readonly out = new Vector3(1, 0, 0);
  private readonly along = new Vector3(0, 1, 0);
  private readonly front = new Vector3(0, 0, 1);
  private readonly origin: Vector3;
  readonly bone: number;

  constructor(
    pose: Pose,
    name: BoneName,
    side: 1 | -1,
    private readonly scale: number,
    private readonly girth: number,
  ) {
    const { position, quaternion } = pose[name];
    this.bone = boneIndex(name);
    this.origin = position;
    for (const axis of [this.out, this.along, this.front]) axis.applyQuaternion(quaternion);
    // Local x points either way depending on the bone; `out` never does.
    if (this.out.x * side < 0) this.out.negate();
  }

  point([out, along, front]: Point): Vector3 {
    return this.origin
      .clone()
      .addScaledVector(this.out, out * this.girth)
      .addScaledVector(this.along, along * this.scale)
      .addScaledVector(this.front, front * this.girth);
  }

  cone(a: Point, b: Point, r0: number, r1: number) {
    return this.part(cone(this.point(a), this.point(b), r0 * this.girth, r1 * this.girth));
  }

  /** Like `cone`, ending at a point of another bone but moving with this one. */
  coneTo(a: Point, b: Vector3, r0: number, r1: number) {
    return this.part(cone(this.point(a), b, r0 * this.girth, r1 * this.girth));
  }

  /** Radii in the same order as a point: out, along, front. */
  egg(centre: Point, [out, along, front]: Point) {
    return this.part(
      ellipsoid(
        this.point(centre),
        [this.out, this.along, this.front],
        [out * this.girth, along * this.scale, front * this.girth],
      ),
    );
  }

  private part(primitive: Primitive) {
    return { primitive, bone: this.bone };
  }
}

export interface Shapes {
  solid: Solid;
  bounds: Box3;
}

const SIDES = [
  ['L', -1],
  ['R', 1],
] as const;

/** A point's place in a bone's own directions, in metres. The pose must not change later. */
export function localPoint(pose: Pose, bone: BoneName, p: Vector3, out: Vector3): Vector3 {
  const { position, quaternion } = pose[bone];
  let m = frames.get(quaternion);
  if (!m) {
    m = new Matrix4().compose(position, quaternion, new Vector3(1, 1, 1)).invert();
    frames.set(quaternion, m);
  }
  const { x, y, z } = p;
  const e = m.elements;
  return out.set(
    e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
    e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
    e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
  );
}
const frames = new WeakMap<Quaternion, Matrix4>();
const probe = new Vector3();
const local = new Vector3();

/** Trunk, arms to the wrist, legs to inside the shoes. */
export function bodyShape(body: BodyMeasurements, pose: Pose): Shapes {
  const s = body.heightM / 1.8;
  const g = s * Math.sqrt(body.build);
  const belly = s * body.build ** 0.8;
  const pelvis = new Limb(pose, 'pelvis', 1, s, g);
  const abdomen = new Limb(pose, 'abdomen', 1, s, belly);
  const chest = new Limb(pose, 'chest', 1, s, g);

  const neck = new Limb(pose, 'neck', 1, s, g);
  const trunk: Group = {
    name: 'trunk',
    softness: 0.06 * s,
    join: 0.03 * s,
    parts: [
      pelvis.egg([0, 0.035, -0.012], [0.138, 0.11, 0.092]),
      pelvis.egg([0, -0.035, 0.012], [0.07, 0.055, 0.06]), // what sits on the saddle
      abdomen.egg([0, 0.05, 0.03], [0.132, 0.17, 0.092]),
      chest.egg([0, 0.1, 0.034], [0.143, 0.19, 0.1]),
      // The yoke of the shoulders, and the base of the neck in the collar.
      chest.cone([-0.125, 0.24, 0.002], [0.125, 0.24, 0.002], 0.054, 0.054),
      chest.coneTo([0, 0.225, -0.002], neck.point([0, 0.03, 0]), 0.07, 0.058),
    ],
  };
  for (const x of [-1, 1]) {
    trunk.parts.push(
      pelvis.egg([0.062 * x, -0.014, -0.034], [0.077, 0.088, 0.072]), // buttocks
      // The long muscles beside the spine keep the small of the back full.
      pelvis.coneTo([0.05 * x, 0.02, -0.022], chest.point([0.055 * x, 0.08, -0.0]), 0.074, 0.07),
      chest.egg([0.088 * x, 0.08, 0.01], [0.062, 0.17, 0.076]), // broad back muscles
      chest.egg([0.075 * x, 0.185, -0.022], [0.066, 0.09, 0.036]), // shoulder blades
      chest.egg([0.062 * x, 0.165, 0.078], [0.075, 0.07, 0.04]), // chest muscles
      // From the side of the neck down to the shoulder.
      chest.coneTo([0.115 * x, 0.25, -0.004], neck.point([0.026 * x, -0.004, -0.008]), 0.044, 0.036),
    );
  }
  const groups: Group[] = [trunk];

  for (const [side, sign] of SIDES) {
    const thigh = new Limb(pose, `thigh${side}`, sign, s, g);
    const shin = new Limb(pose, `shin${side}`, sign, s, g);
    const foot = new Limb(pose, `foot${side}`, sign, s, s);
    const thighLength = body.thigh / s;
    const shinLength = body.shin / s;
    const T = (t: number) => t * thighLength;
    const S = (t: number) => t * shinLength;
    groups.push({
      name: `leg${side}`,
      softness: 0.022 * s,
      join: 0.045 * s,
      parts: [
        thigh.cone([0.004, 0.0, -0.004], [0, T(1), -0.002], 0.078, 0.046),
        thigh.egg([0.01, T(0.44), 0.024], [0.063, 0.2, 0.054]), // front of the thigh
        thigh.egg([0.034, T(0.6), 0.008], [0.036, 0.16, 0.042]), // its outer side
        thigh.egg([-0.027, T(0.83), 0.02], [0.028, 0.062, 0.028]), // teardrop above the knee
        thigh.egg([0.026, T(0.79), 0.018], [0.024, 0.06, 0.027]), // and its smaller twin outside
        thigh.egg([0, T(0.48), -0.034], [0.054, 0.185, 0.046]), // hamstrings
        thigh.egg([-0.02, T(0.16), -0.002], [0.066, 0.12, 0.07]), // inner thigh
        // The knee is a hinge, wider than deep: flat in front, tendons to each side behind.
        thigh.cone([-0.013, T(0.985), 0.003], [0.013, T(0.985), 0.003], 0.041, 0.041),
        thigh.cone([0, T(0.84), 0.034], [0, T(0.99), 0.034], 0.016, 0.015),
        thigh.cone([-0.027, T(0.72), -0.03], [-0.027, T(1.0), -0.03], 0.017, 0.012),
        thigh.cone([0.028, T(0.72), -0.03], [0.029, T(1.0), -0.028], 0.017, 0.012),
        shin.egg([0, S(-0.015), 0.037], [0.023, 0.029, 0.013]), // kneecap
        shin.cone([0, S(0.02), 0.036], [0, S(0.115), 0.034], 0.0115, 0.0125), // the tendon below it
        shin.cone([-0.013, S(0.035), 0.002], [0.013, S(0.035), 0.002], 0.041, 0.04),
        shin.cone([0, S(0.05), 0.002], [0, S(0.5), 0.0], 0.043, 0.034),
        shin.cone([0, S(0.45), 0.0], [0, S(0.98), 0], 0.035, 0.027),
        shin.cone([-0.006, S(0.13), 0.029], [-0.003, S(0.8), 0.017], 0.012, 0.01), // shinbone
        shin.egg([-0.021, S(0.265), -0.033], [0.034, 0.1, 0.035]), // calf, inner and lower head
        shin.egg([0.021, S(0.235), -0.029], [0.031, 0.088, 0.034]), // calf, outer head
        shin.egg([0, S(0.46), -0.013], [0.036, 0.12, 0.027]),
        shin.egg([0.017, S(0.34), 0.01], [0.024, 0.13, 0.025]),
        shin.cone([0, S(0.62), -0.02], [0, S(1), -0.031], 0.013, 0.011), // Achilles tendon
        shin.egg([0.027, S(0.99), -0.004], [0.012, 0.018, 0.013]),
        shin.egg([-0.027, S(0.975), 0.003], [0.012, 0.018, 0.014]),
        foot.cone([0, -0.014, -0.012], [0, 0.036, -0.043], 0.032, 0.026),
      ],
    });
  }
  for (const [side, sign] of SIDES) {
    const upper = new Limb(pose, `upperArm${side}`, sign, s, g);
    const fore = new Limb(pose, `forearm${side}`, sign, s, g);
    const upperLength = body.upperArm / s;
    const foreLength = body.forearm / s;
    const U = (t: number) => t * upperLength;
    const F = (t: number) => t * foreLength;
    groups.push({
      name: `arm${side}`,
      softness: 0.022 * s,
      join: 0.05 * s,
      parts: [
        upper.cone([0, 0, 0], [0, U(1), 0], 0.046, 0.0345),
        upper.egg([0.006, U(0.12), 0.0], [0.05, 0.095, 0.054]), // shoulder muscle
        upper.egg([0, U(0.5), -0.017], [0.034, 0.1, 0.033]), // biceps
        upper.egg([-0.01, U(0.44), 0.016], [0.029, 0.11, 0.031]), // triceps, long
        upper.egg([0.016, U(0.4), 0.014], [0.027, 0.095, 0.03]), // and outer head
        upper.cone([-0.013, U(0.985), 0.002], [0.013, U(0.985), 0.002], 0.029, 0.03),
        fore.egg([0, F(-0.005), 0.024], [0.0135, 0.024, 0.0125]), // point of the elbow
        fore.cone([0, 0, 0], [0, F(0.45), 0], 0.0335, 0.031),
        // Two bones side by side make the wrist flat.
        fore.cone([-0.008, F(0.4), 0], [-0.0095, F(1.03), 0], 0.0255, 0.0162),
        fore.cone([0.008, F(0.4), 0], [0.0095, F(1.03), 0.002], 0.0255, 0.0168),
        fore.egg([0.014, F(0.26), -0.007], [0.0265, 0.105, 0.029]), // outer forearm
        fore.egg([-0.014, F(0.28), -0.001], [0.028, 0.105, 0.031]), // inner forearm
      ],
    });
  }

  const shape = (d: number, x: number, y: number, z: number) => {
    probe.set(x, y, z);
    if (d > 0.025 || d < -0.025) return d;
    // The jersey spans the hollow along the spine, from muscle to muscle.
    const c = localPoint(pose, 'chest', probe, local);
    if (c.z < 0 && Math.abs(c.x) < 0.09 * s) {
      const lengthwise = bump(c.y / s, -0.06, 0.2, 0.09);
      d -= 0.0075 * s * Math.exp(-((c.x / (0.034 * s)) ** 2)) * lengthwise;
    }
    // Pockets across the small of the back, full of food.
    const p = localPoint(pose, 'abdomen', probe, local);
    if (p.z < 0) {
      const px = Math.abs(p.x) / s;
      d -= 0.007 * s * bump(px, 0, 0.075, 0.045) * bump(p.y / s, -0.06, 0.04, 0.028);
    }
    // The collar is open; the neck comes out of it.
    // Its rim stands off the skin.
    const above = collarHeight(body, pose, probe);
    const near = ramp((0.085 * s - Math.hypot(fieldPoint.x, fieldPoint.z)) / (0.02 * s));
    return cutOff(d - 0.0055 * s * near * ramp(above / (0.022 * s) + 1), above, 0.008 * s);
  };
  return { solid: { groups, shape }, bounds: boundsOf(pose, 0.2 * s) };
}

/** How deep inside each garment a point is, in metres; negative is bare. */
export interface GarmentFields {
  jersey: number;
  shorts: number;
  socks: number;
  /** Inside the jersey's collar and cuffs. */
  accent: number;
  /** Which part of the body it is on, for cutting the cloth. */
  region: Region;
  /** From the seam between sleeve and trunk, into the sleeve. */
  armhole: number;
}
export type Region = 'trunk' | 'arm' | 'thigh' | 'shin';

/** Takes away what is above `cut`, leaving a rounded edge: the mesh frays a sharp one. */
const cutOff = (d: number, cut: number, k: number): number => -blend(-d, -cut, k);

/** How far a point is above the rim of the collar, which dips at the throat. */
function collarHeight(body: BodyMeasurements, pose: Pose, p: Vector3): number {
  const q = localPoint(pose, 'neck', p, fieldPoint);
  return q.y + 0.35 * q.z - 0.034 * (body.heightM / 1.8);
}

/** Thickness of what is worn at a point, in metres: garments end in an edge. */
export function clothThickness(body: BodyMeasurements, { jersey, shorts, socks }: GarmentFields): number {
  const s = body.heightM / 1.8;
  const layer = (field: number, thickness: number) => thickness * soft(field, 0.004);
  return s * Math.max(layer(jersey, 0.0034), layer(shorts, 0.002), layer(socks, 0.0018));
}

const SLEEVE = 0.66;
const SHORTS_LEG = 0.7;
const SOCK = 0.155;
const BARE = -0.05;
const fieldPoint = new Vector3();

export function garmentFields(body: BodyMeasurements, pose: Pose, p: Vector3): GarmentFields {
  const s = body.heightM / 1.8;
  const side = p.x >= 0 ? 'R' : 'L';
  const q = fieldPoint;
  // Distance to a bone's middle line, relative to how thick the body is there.
  let along = 0;
  const off = (bone: BoneName, length: number, thickness: number) => {
    localPoint(pose, bone, p, q);
    along = q.y;
    const past = q.y - Math.min(Math.max(q.y, 0), length);
    return Math.sqrt(q.x * q.x + past * past + q.z * q.z) / thickness;
  };

  const trunk = Math.min(
    off('pelvis', 0.11 * s, 0.13), off('abdomen', 0.15 * s, 0.12), off('chest', 0.28 * s, 0.13),
  );
  const thigh = off(`thigh${side}`, body.thigh, 0.075);
  const thighAlong = along;
  const shin = off(`shin${side}`, body.shin, 0.045);
  const shinAlong = along;
  const foot = off(`foot${side}`, 0.1 * s, 0.045);
  const upperArm = off(`upperArm${side}`, body.upperArm, 0.047);
  const armAlong = along;
  const forearm = off(`forearm${side}`, body.forearm, 0.034);

  // The jersey ends over the hips, much lower behind than in front.
  const pelvis = localPoint(pose, 'pelvis', p, q);
  const hem = pelvis.y - 0.024 * s - 0.42 * pelvis.z;
  const sleeve = SLEEVE * body.upperArm - armAlong;
  const rim = collarHeight(body, pose, p) + 0.026 * s;
  const collar = Math.min(rim, 0.082 * s - Math.hypot(fieldPoint.x, fieldPoint.z));

  const armhole = (trunk - upperArm) * 0.047 * s;
  const on = (region: Region) => ({ region, armhole });
  switch (Math.min(trunk, thigh, shin, foot, upperArm, forearm)) {
    case trunk:
      return { ...on('trunk'), jersey: hem, shorts: 0.05, socks: BARE, accent: collar };
    case thigh:
      return {
        ...on('thigh'),
        jersey: hem,
        shorts: SHORTS_LEG * body.thigh - thighAlong,
        socks: BARE,
        accent: BARE,
      };
    case upperArm:
      return { ...on('arm'), jersey: sleeve, shorts: BARE, socks: BARE, accent: Math.max(0.022 * s - sleeve, collar) };
    case forearm:
      return { ...on('arm'), jersey: BARE, shorts: BARE, socks: BARE, accent: BARE };
    default:
      return { ...on('shin'), jersey: BARE, shorts: BARE, socks: shinAlong - (body.shin - SOCK * s), accent: BARE };
  }
}

/** Neck and head, bare. */
export function headShape(body: BodyMeasurements, pose: Pose): Shapes {
  const s = body.heightM / 1.8;
  const neckGirth = s * body.build ** 0.4;
  const head = new Limb(pose, 'head', 1, s, s);
  const neck = new Limb(pose, 'neck', 1, s, neckGirth);
  const n = body.neck / s;
  const parts = [
    neck.cone([0, -0.05, -0.004], [0, n, 0.004], 0.052, 0.049),
    head.cone([0, -0.03, -0.022], [0, 0.05, -0.03], 0.048, 0.06),
    head.egg([0, 0.088, -0.006], [0.074, 0.092, 0.094]),
    head.egg([0, 0.022, 0.034], [0.054, 0.06, 0.055]), // face
    head.egg([0, -0.026, 0.05], [0.029, 0.021, 0.034]), // jaw
    head.egg([0, -0.037, 0.0765], [0.0175, 0.0145, 0.0145]), // chin
    head.egg([0, -0.01, 0.072], [0.028, 0.02, 0.0155]), // teeth behind the lips
    neck.egg([0, 0.075, 0.043], [0.009, 0.013, 0.011]), // Adam's apple
  ];
  const features = [
    head.cone([0, 0.057, 0.0885], [0, 0.019, 0.1075], 0.0068, 0.0086), // nose
  ];
  const lips = [
    head.egg([0, -0.0077, 0.0895], [0.021, 0.0042, 0.0072]),
    head.egg([0, -0.0168, 0.088], [0.0175, 0.0051, 0.0077]),
  ];
  for (const x of [-1, 1]) {
    parts.push(head.egg([0.04 * x, 0.03, 0.058], [0.022, 0.017, 0.024])); // cheekbones
    parts.push(head.egg([0.036 * x, 0.004, 0.045], [0.0195, 0.032, 0.0295])); // cheeks
    parts.push(head.cone([0.0475 * x, -0.002, 0.01], [0.016 * x, -0.038, 0.066], 0.0155, 0.0135));
    // The muscle from behind the ear to the collarbone.
    parts.push(neck.coneTo([0.017 * x, -0.03, 0.044], head.point([0.05 * x, 0.004, -0.014]), 0.0115, 0.012));
    features.push(head.egg([0.0092 * x, 0.0145, 0.0985], [0.0062, 0.0058, 0.0092])); // nostrils
    features.push(head.cone([0.01 * x, 0.066, 0.088], [0.045 * x, 0.066, 0.07], 0.0095, 0.009)); // brow
    features.push(head.egg([0.0765 * x, 0.029, -0.006], [0.0095, 0.03, 0.0175])); // ears
    features.push(head.egg([0.0745 * x, 0.004, 0.001], [0.0065, 0.0095, 0.0085])); // their lobes
  }
  const bounds = new Box3();
  for (const p of [neck.point([0, -0.07, 0]), head.point([0, 0.1, 0])]) bounds.expandByPoint(p);
  bounds.expandByScalar(0.15 * s);
  return {
    solid: {
      groups: [
        { name: 'head', softness: 0.03 * s, join: 0.02 * s, parts },
        { name: 'features', softness: 0.006 * s, join: 0.01 * s, parts: features },
        { name: 'lips', softness: 0.002 * s, join: 0.006 * s, parts: lips },
      ],
      shape(d, x, y, z) {
        if (d > 0.02 * s || d < -0.02 * s) return d;
        const p = localPoint(pose, 'head', probe.set(x, y, z), local).divideScalar(s);
        const side = Math.abs(p.x);
        // The bowl of the ear, and the corners of the mouth.
        const bowl = Math.exp(-(((side - 0.087) / 0.009) ** 2 + ((p.y - 0.027) / 0.012) ** 2 + ((p.z - 0.001) / 0.0085) ** 2));
        const corner = Math.exp(-(((side - 0.0225) / 0.006) ** 2 + ((p.y + 0.0125) / 0.006) ** 2 + ((p.z - 0.079) / 0.012) ** 2));
        return d + (0.0065 * bowl + 0.0022 * corner) * s;
      },
    },
    bounds,
  };
}

/** A gloved hand closed round the hood. */
export function handShape(body: BodyMeasurements, pose: Pose, side: 'L' | 'R'): Shapes {
  const s = body.heightM / 1.8;
  const hand = new Limb(pose, `hand${side}`, side === 'R' ? 1 : -1, s, s);
  const palm = [
    hand.cone([0, -0.034, 0.003], [0, 0.01, 0], 0.0355, 0.0295), // cuff
    hand.egg([0.004, 0.045, -0.002], [0.043, 0.05, 0.02]),
    hand.egg([-0.022, 0.03, -0.014], [0.022, 0.036, 0.017]), // ball of the thumb
  ];
  const fingers = [];
  // From the forefinger, by the thumb, to the little one.
  for (let i = 0; i < 4; i++) {
    const out = -0.026 + 0.0205 * i;
    const reach = [0.004, 0.008, 0.003, -0.01][i]!;
    const r = [0.0105, 0.0108, 0.0102, 0.0092][i]!;
    const knuckle: Point = [out, 0.082 + reach, -0.001];
    const middle: Point = [out + 0.004, 0.111 + reach, -0.024];
    const last: Point = [out + 0.001, 0.106 + reach, -0.05];
    const tip: Point = [out - 0.006, 0.09 + reach, -0.063];
    fingers.push(
      hand.cone(knuckle, middle, r, r * 0.96),
      hand.cone(middle, last, r * 0.96, r * 0.9),
      hand.cone(last, tip, r * 0.9, r * 0.8),
    );
  }
  const thumb = [
    hand.cone([-0.03, 0.022, -0.012], [-0.05, 0.056, -0.022], 0.0145, 0.0125),
    hand.cone([-0.05, 0.056, -0.022], [-0.05, 0.084, -0.036], 0.012, 0.0095),
  ];
  const bounds = new Box3();
  for (const p of [hand.point([0, -0.04, 0]), hand.point([0, 0.1, -0.03])]) bounds.expandByPoint(p);
  bounds.expandByScalar(0.075 * s);
  return {
    solid: {
      groups: [
        { name: 'palm', softness: 0.02 * s, join: 0.01 * s, parts: palm },
        { name: 'fingers', softness: 0.004 * s, join: 0.014 * s, parts: fingers },
        { name: 'thumb', softness: 0.006 * s, join: 0.016 * s, parts: thumb },
      ],
      // The cuff ends straight, round the wrist.
      shape: (d, x, y, z) =>
        cutOff(d, -localPoint(pose, `hand${side}`, probe.set(x, y, z), local).y - 0.03 * s, 0.007 * s),
    },
    bounds,
  };
}

/** Depth of the shoe's sole below the ankle. */
const soleDepth = (body: BodyMeasurements) => body.ankleUp;

export function shoeShape(body: BodyMeasurements, pose: Pose, side: 'L' | 'R'): Shapes {
  const s = body.heightM / 1.8;
  const name = `foot${side}` as const;
  const foot = new Limb(pose, name, side === 'R' ? 1 : -1, s, s);
  const parts = [
    foot.egg([0, -0.028, -0.04], [0.0335, 0.041, 0.05]), // heel cup
    foot.cone([0, -0.01, -0.03], [0, 0.03, -0.034], 0.0395, 0.0395),
    foot.cone([0, 0.02, -0.036], [0.002, 0.1, -0.056], 0.0395, 0.029),
    foot.egg([0.004, 0.115, -0.057], [0.0455, 0.062, 0.031]), // ball of the foot
    foot.egg([-0.003, 0.158, -0.062], [0.034, 0.041, 0.0215]), // toes
  ];
  const bounds = new Box3();
  for (const p of [foot.point([0, -0.05, 0]), foot.point([0, 0.2, -0.05])]) bounds.expandByPoint(p);
  bounds.expandByScalar(0.08 * s);
  const depth = soleDepth(body);
  return {
    solid: {
      groups: [{ name: 'shoe', softness: 0.025 * s, join: 0.01 * s, parts }],
      shape(d, x, y, z) {
        const p = localPoint(pose, name, probe.set(x, y, z), local).divideScalar(s);
        // Open round the ankle: high at the heel, low under the ankle bones, up again at
        // the tongue. Farther forward nothing is cut away.
        const rim = -0.004 + 0.022 * ramp((-0.01 - p.y) / 0.05) + 0.012 * ramp((p.y - 0.012) / 0.03) + 0.08 * ramp((p.y - 0.045) / 0.035);
        const open = (p.z - rim) * s;
        // A padded edge, and the flat bed that the sole is glued to.
        d -= 0.0022 * s * Math.exp(-((open / (0.006 * s)) ** 2));
        return Math.max(cutOff(d, open, 0.009 * s), -(p.z + depth / s - 0.004) * s);
      },
    },
    bounds,
  };
}

/** Where a line from outside meets a solid. */
export function onSurface(solid: Solid, from: Vector3, to: Vector3): Vector3 {
  const at = from.clone();
  const direction = to.clone().sub(from);
  const length = direction.length();
  direction.divideScalar(length);
  for (let i = 0, gone = 0; i < 40 && gone < length; i++) {
    const step = solidDistance(solid, at.x, at.y, at.z) * 0.8;
    if (step < 1e-4) break;
    at.addScaledVector(direction, step);
    gone += step;
  }
  return at;
}

/** The sole from heel (0) to toe (1): how far forward, sideways and up, and half its width. */
export function soleAt(body: BodyMeasurements, t: number) {
  const y = -0.059 + 0.254 * t;
  const ends = Math.sqrt(Math.max(1 - Math.max(1 - t / 0.13, 0) ** 2, 0.02)) * Math.sqrt(Math.max(1 - Math.max((t - 0.8) / 0.2, 0) ** 2, 0.02));
  const width = 0.0275 - 0.0035 * bump(t, 0.35, 0.4, 0.14) + 0.0145 * bump(t, 0.68, 0.74, 0.28);
  return {
    y, x: 0.004 * bump(t, 0.6, 0.72, 0.3) - 0.004 * ramp((t - 0.8) / 0.2),
    z: -soleDepth(body) / (body.heightM / 1.8) + 0.0032 + 0.007 * ramp((t - 0.78) / 0.24) ** 1.5,
    half: width * ends,
  };
}

/**
 * The helmet's vents: channels from front to back at these distances from the
 * middle, between these angles over the crown (0 straight up, positive toward
 * the face). The mesh dips there; the material draws their sharp edges.
 */
export const VENTS = {
  channels: [{ x: 0, half: 0.0085 }, { x: 0.031, half: 0.0085 }, { x: 0.06, half: 0.0075 }],
  spans: [[-1.35, -0.62], [-0.48, 0.3], [0.44, 1.12]],
  centre: { y: 0.06, z: -0.01 },
  radius: 0.115,
  /** Channels draw together toward the back, by this much per radian. */
  taper: 0.2,
} as const;

export function helmetShape(body: BodyMeasurements, pose: Pose): Shapes {
  const s = body.heightM / 1.8;
  const head = new Limb(pose, 'head', 1, s, s);
  const parts = [
    head.egg([0, 0.092, 0.0], [0.092, 0.107, 0.118]),
    head.egg([0, 0.088, -0.05], [0.08, 0.088, 0.1]), // tail
  ];
  const bounds = new Box3().expandByPoint(head.point([0, 0.1, -0.01]));
  bounds.expandByScalar(0.18 * s);
  return {
    solid: {
      groups: [{ name: 'helmet', softness: 0.03 * s, join: 0.01 * s, parts }],
      shape(d, x, y, z) {
        const p = localPoint(pose, 'head', probe.set(x, y, z), local).divideScalar(s);
        // Channels sink 4 mm; the brim is higher over the eyes than at the nape.
        const carved = d / s + 0.004 * soft(helmetVent(p), 0.01);
        const brim = 0.052 + 0.2 * p.z + 2.2 * Math.max(p.z, 0) ** 2 - p.y;
        return Math.max(carved, brim) * s;
      },
    },
    bounds,
  };
}

/** Positive inside a vent channel, by how far. In units of a 1.80 m rider. */
function helmetVent(p: Vector3): number {
  const { channels, spans, centre, radius, taper } = VENTS;
  const angle = Math.atan2(p.z - centre.z, p.y - centre.y);
  const spread = 1 - taper * Math.max(-angle, 0);
  let deepest = -1;
  for (const { x, half } of channels) {
    const across = half - Math.abs(Math.abs(p.x) - x * spread);
    for (const [from, to] of spans) {
      deepest = Math.max(deepest, Math.min(across, Math.min(angle - from, to - angle) * radius));
    }
  }
  return deepest;
}

/** How far a point of the helmet is under its brim. */
export function brimField(body: BodyMeasurements, pose: Pose, p: Vector3): number {
  const s = body.heightM / 1.8;
  const q = localPoint(pose, 'head', p, local).divideScalar(s);
  return 0.052 + 0.2 * q.z + 2.2 * Math.max(q.z, 0) ** 2 + 0.004 - q.y;
}

/** Bare fingers: road gloves end at the middle joint. Positive on skin. */
export function fingerField(body: BodyMeasurements, pose: Pose, side: 'L' | 'R', p: Vector3): number {
  const s = body.heightM / 1.8;
  const q = localPoint(pose, `hand${side}`, p, local).divideScalar(s);
  return Math.min(-q.z - 0.023, q.y - 0.05);
}

/** Where blood shows through the skin of the face: ears, nose, lips and cheeks. 0 to 1. */
export function faceFlush(q: Vector3): number {
  const x = Math.abs(q.x);
  const spot = (dx: number, dy: number, dz: number, r: number) =>
    Math.exp(-((x - dx) ** 2 + (q.y - dy) ** 2 + (q.z - dz) ** 2) / (r * r));
  const lips = Math.exp(-(((q.y + 0.0125) / 0.0095) ** 2)) * ramp((q.z - 0.08) / 0.006) * ramp((0.024 - x) / 0.006);
  return Math.min(0.8 * spot(0.084, 0.028, -0.006, 0.024) + 0.6 * spot(0, 0.018, 0.114, 0.013) + 0.35 * spot(0.045, 0.02, 0.072, 0.024) + 0.35 * lips, 1);
}

/** Scalp hair where it shows between helmet and collar. */
export function hairField(body: BodyMeasurements, pose: Pose, p: Vector3): number {
  const s = body.heightM / 1.8;
  const q = localPoint(pose, 'head', p, local).divideScalar(s);
  return Math.min(q.y - 0.012 - Math.max(q.z + 0.03, 0) * 1.1, 0.012 - q.z);
}

/** 1 between `lo` and `hi`, easing to 0 over `edge` outside them. */
function bump(x: number, lo: number, hi: number, edge: number): number {
  return ramp((x - lo) / edge + 1) * ramp((hi - x) / edge + 1);
}
export function ramp(x: number): number {
  const t = Math.min(Math.max(x, 0), 1);
  return t * t * (3 - 2 * t);
}
/** 0 outside, 1 inside, over `edge` centred on the border. */
function soft(field: number, edge: number): number {
  return ramp(field / edge + 0.5);
}

function boundsOf(pose: Pose, margin: number): Box3 {
  const bounds = new Box3();
  for (const name of BONES) bounds.expandByPoint(pose[name].position);
  return bounds.expandByScalar(margin);
}
