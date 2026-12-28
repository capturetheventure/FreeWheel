import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  SphereGeometry,
  Vector3,
} from 'three/webgpu';
import { randomStream } from '../noise';
import type { Foliage } from '../textures';

/**
 * Trees grown from rules. A model is one geometry holding wood and foliage;
 * foliage is flat cards textured with sprays of leaves. The `part` attribute
 * says, per vertex: how much daylight reaches it inside the crown, how much
 * the wind moves it, and whether it is leaf (1) or wood (0).
 */
export interface TreeModel {
  /** Close up, a few dozen metres. */
  near: BufferGeometry;
  /** The same crown from fewer, larger cards. */
  middle: BufferGeometry;
  /** A few dozen triangles, only for casting distant shadows. */
  hull: BufferGeometry;
  /** Metres, at scale 1. */
  height: number;
  radius: number;
  /** Below this there is little but the trunk. */
  underside: number;
  foliage: Foliage;
  /** How little light gets through the crown, 0 to 1. Distant trees are shaded by it. */
  dense: number;
  leaf: [Color, Color];
  bark: Color;
}

/** Grows one species. Takes some milliseconds. */
export function growTree(species: number): TreeModel {
  return recipes()[species]!();
}

/** How each species grows, in the order of `SPECIES`: none of them does until it is asked to. */
export function recipes(): (() => TreeModel)[] {
  return [
    leafy({
      seed: 11, height: 14, trunk: 0.34, bare: 2.6, radius: 5.6, puffs: 30, puffSize: 2,
      cards: 36, card: 1.6, foliage: 'broad', crown: 'round', flat: 0.72,
      leaf: [new Color(0x3c5520), new Color(0x66803a)], bark: new Color(0x5d5143),
    }),
    leafy({
      seed: 29, height: 13.5, trunk: 0.16, bare: 2.4, radius: 2.8, puffs: 28, puffSize: 1.15,
      cards: 30, card: 1.15, foliage: 'small', crown: 'tall', flat: 1.1, droop: 0.55,
      leaf: [new Color(0x55702d), new Color(0x839647)], bark: new Color(0xb9b4a8),
    }),
    conifer({
      seed: 83, height: 17, radius: 3.1, whorls: 48, twigs: 17, sparse: 0, width: 1.35,
      leaf: [new Color(0x263f24), new Color(0x436233)], bark: new Color(0x574739),
    }),
    leafy({
      seed: 47, height: 15.5, trunk: 0.26, bare: 7.6, radius: 3.5, puffs: 21, puffSize: 1.2,
      cards: 40, card: 0.8, foliage: 'tufts', crown: 'flat', flat: 0.5,
      leaf: [new Color(0x34492c), new Color(0x56693f)], bark: new Color(0x6c5a4b),
    }),
    leafy({
      seed: 71, height: 2.3, trunk: 0.04, bare: 0.1, radius: 1.35, puffs: 12, puffSize: 0.62,
      cards: 24, card: 0.8, foliage: 'small', crown: 'round', flat: 0.9,
      leaf: [new Color(0x4c662b), new Color(0x7a9148)], bark: new Color(0x5a4c3c),
    }),
    leafy({
      seed: 97, height: 16.5, trunk: 0.3, bare: 2.9, radius: 4.3, puffs: 32, puffSize: 1.75,
      cards: 34, card: 1.45, foliage: 'broad', crown: 'tall', flat: 0.85,
      leaf: [new Color(0x47602a), new Color(0x728a42)], bark: new Color(0x68604f),
    }),
    // Larch: airy, light green, no two whorls alike.
    conifer({
      seed: 61, height: 18, radius: 3.7, whorls: 42, twigs: 14, sparse: 0.32, width: 1.25,
      leaf: [new Color(0x48672a), new Color(0x7d9446)], bark: new Color(0x6e5647),
    }),
    // Dwarf pine: a thicket as wide as it is high, lying on the slope.
    leafy({
      seed: 53, height: 1.75, trunk: 0.05, bare: 0.08, radius: 1.75, puffs: 14, puffSize: 0.66,
      cards: 22, card: 0.72, foliage: 'tufts', crown: 'round', flat: 0.7,
      leaf: [new Color(0x3a5528), new Color(0x64803f)], bark: new Color(0x5a4a3c),
    }),
    // Desert oak: tall and thin, everything on it hangs.
    leafy({
      seed: 37, height: 12, trunk: 0.17, bare: 4.6, radius: 2.1, puffs: 22, puffSize: 0.62,
      cards: 24, card: 1.35, foliage: 'needles', crown: 'round', flat: 1.7, droop: 1.5,
      leaf: [new Color(0x46492b), new Color(0x74764a)], bark: new Color(0x4b3c30),
    }),
    // Ghost gum: a pale trunk, and leaves only at the ends of long limbs.
    leafy({
      seed: 43, height: 10.5, trunk: 0.23, bare: 3.7, radius: 4.3, puffs: 14, puffSize: 1.3,
      cards: 30, card: 1.05, foliage: 'small', crown: 'flat', flat: 0.55, droop: 0.4,
      leaf: [new Color(0x434e26), new Color(0x727d42)], bark: new Color(0xd3c8b4),
    }),
    // Mulga: several stems' worth of grey-green on one, open like a vase.
    leafy({
      seed: 59, height: 5, trunk: 0.11, bare: 1.35, radius: 2.5, puffs: 14, puffSize: 0.85,
      cards: 26, card: 0.8, foliage: 'small', crown: 'flat', flat: 0.65,
      leaf: [new Color(0x4a5230), new Color(0x767c4c)], bark: new Color(0x5d4b3c),
    }),
    leafy({
      seed: 67, height: 1.35, trunk: 0.035, bare: 0.05, radius: 1.05, puffs: 12, puffSize: 0.5,
      cards: 22, card: 0.55, foliage: 'small', crown: 'round', flat: 0.85,
      leaf: [new Color(0x4b5034), new Color(0x7c8058)], bark: new Color(0x6a5a4a),
    }),
    // Spinifex: a round cushion of spikes, the colour of straw.
    leafy({
      seed: 73, height: 0.62, trunk: 0.02, bare: 0.02, radius: 0.62, puffs: 10, puffSize: 0.34,
      cards: 20, card: 0.5, foliage: 'tufts', crown: 'round', flat: 0.8,
      leaf: [new Color(0x6c6638), new Color(0x9f925a)], bark: new Color(0x8a7a50),
    }),
    // Heath: a low cushion much wider than high, that grows into the next one.
    leafy({
      seed: 101, height: 1.15, trunk: 0.03, bare: -0.1, radius: 2.5, puffs: 34, puffSize: 0.72,
      cards: 20, card: 0.6, foliage: 'small', crown: 'round', flat: 0.62,
      leaf: [new Color(0x46542a), new Color(0x8c9450)], bark: new Color(0x5a4c3c),
    }),
    // Wattle in flower: yellow all over.
    leafy({
      seed: 103, height: 1.7, trunk: 0.035, bare: 0, radius: 1.6, puffs: 16, puffSize: 0.62,
      cards: 22, card: 0.55, foliage: 'small', crown: 'round', flat: 0.75,
      leaf: [new Color(0x5e6424), new Color(0xb09434)], bark: new Color(0x5a4c3c),
    }),
    // Island pine: dark whorls with sky between them, planted by whoever came first.
    conifer({
      seed: 107, height: 15, radius: 2.5, whorls: 22, twigs: 13, sparse: 0.12, width: 0.8,
      leaf: [new Color(0x1d3020), new Color(0x35502f)], bark: new Color(0x4d4238),
    }),
  ];
}

class Builder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  private readonly part: number[] = [];
  private readonly index: number[] = [];

  /** A tapered tube through the points. `daylight` darkens wood inside the crown. */
  tube(points: Vector3[], radii: number[], sides: number, daylight: number, sway: number): void {
    const direction = new Vector3();
    const u = new Vector3();
    const v = new Vector3();
    const first = this.position.length / 3;
    let along = 0;
    points.forEach((p, i) => {
      direction
        .subVectors(points[Math.min(i + 1, points.length - 1)]!, points[Math.max(i - 1, 0)]!)
        .normalize();
      u.set(direction.y, -direction.x, 0.01).cross(direction).normalize();
      v.crossVectors(direction, u);
      if (i > 0) along += p.distanceTo(points[i - 1]!);
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const nx = u.x * Math.cos(a) + v.x * Math.sin(a);
        const ny = u.y * Math.cos(a) + v.y * Math.sin(a);
        const nz = u.z * Math.cos(a) + v.z * Math.sin(a);
        this.position.push(p.x + nx * radii[i]!, p.y + ny * radii[i]!, p.z + nz * radii[i]!);
        this.normal.push(nx, ny, nz);
        this.uv.push((k / sides) * Math.max(1, Math.round(radii[0]! * 4)), along / 1.6);
        this.part.push(daylight, (sway * i) / (points.length - 1), 0);
      }
    });
    const ring = sides + 1;
    for (let i = 0; i < points.length - 1; i++) {
      for (let k = 0; k < sides; k++) {
        const a = first + i * ring + k;
        this.index.push(a, a + ring, a + 1, a + 1, a + ring, a + ring + 1);
      }
    }
  }

  /**
   * One leaf card from its foot, spanning `right` and `up` (full size). Its
   * normal is given rather than its own, so a crown shades like a solid body
   * instead of a pile of cards.
   */
  card(
    foot: Vector3,
    right: Vector3,
    up: Vector3,
    normalAt: (p: Vector3) => Vector3,
    daylight: number,
    sway: number,
  ): void {
    const first = this.position.length / 3;
    for (const [s, t] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const p = foot.clone().addScaledVector(right, s - 0.5).addScaledVector(up, t);
      const n = normalAt(p);
      this.position.push(p.x, p.y, p.z);
      this.normal.push(n.x, n.y, n.z);
      this.uv.push(s, t);
      this.part.push(daylight, sway, 1);
    }
    this.index.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2));
    geometry.setAttribute('part', new BufferAttribute(new Float32Array(this.part), 3));
    geometry.setIndex(this.index);
    return geometry;
  }
}

interface LeafyOptions {
  seed: number;
  height: number;
  /** Radius at the ground. */
  trunk: number;
  /** Height of the lowest foliage. */
  bare: number;
  radius: number;
  puffs: number;
  puffSize: number;
  /** Cards per puff. */
  cards: number;
  /** Size of a card. */
  card: number;
  foliage: Foliage;
  crown: 'round' | 'tall' | 'flat';
  /** Height of a puff relative to its width. */
  flat: number;
  /** How much shoots hang, 0 to 1. */
  droop?: number;
  leaf: [Color, Color];
  bark: Color;
}

/** A trunk whose branches each end in a puff of foliage; the puffs form the crown. */
const leafy = (o: LeafyOptions) => (): TreeModel => {
  const random = randomStream(o.seed);
  const crownBottom = o.bare;
  const crownTop = o.height;
  const middleY = o.crown === 'round' ? 0.52 : o.crown === 'tall' ? 0.42 : 0.6;
  const centre = new Vector3(0, crownBottom + (crownTop - crownBottom) * middleY, 0);
  const half = (crownTop - crownBottom) / 2;

  const puffs: { at: Vector3; size: number }[] = [];
  for (let i = 0; i < o.puffs; i++) {
    // Evenly around the crown, mostly at its surface, with some in the middle.
    const t = (i + 0.5) / o.puffs;
    const y = 1 - 2 * t;
    const a = i * 2.39996 + random() * 0.7;
    const r = Math.sqrt(1 - y * y);
    // No two limbs are equally long: the outline is ragged and has gaps.
    const depth = i % 6 === 5 ? 0.35 : 0.62 + 0.36 * random();
    const wide = o.crown === 'tall' ? 0.75 + 0.4 * (1 - Math.abs(y + 0.3)) : 1;
    puffs.push({
      at: new Vector3(
        Math.cos(a) * r * o.radius * depth * wide,
        centre.y + y * half * depth * (o.crown === 'flat' ? 0.75 : 0.92),
        Math.sin(a) * r * o.radius * depth * wide,
      ),
      size: o.puffSize * (0.62 + 0.7 * random()),
    });
  }

  const bend = new Vector3((random() - 0.5) * 0.06, 1, (random() - 0.5) * 0.06);
  const trunkAt = (y: number) =>
    new Vector3(
      bend.x * y + Math.sin(y * 0.7 + o.seed) * 0.03 * o.radius * (y / o.height),
      y,
      bend.z * y,
    );

  const make = (fraction: number, enlarge: number, sides: number, branches: boolean) => {
    const cardRandom = randomStream(o.seed + 5);
    const builder = new Builder();
    const top = crownBottom + (crownTop - crownBottom) * 0.8;
    const trunkPoints: Vector3[] = [];
    const trunkRadii: number[] = [];
    const segments = branches ? 7 : 4;
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      trunkPoints.push(trunkAt(-0.6 + (top + 0.6) * t));
      // A wider foot, then an even taper.
      trunkRadii.push(o.trunk * (1.02 - 0.85 * t) * (i === 0 ? 1.5 : 1));
    }
    builder.tube(trunkPoints, trunkRadii, sides, 0.75, 0.25);

    for (const { at, size } of puffs) {
      if (branches) {
        const from = trunkAt(Math.max(crownBottom * 0.75, at.y - at.distanceTo(trunkAt(at.y)) * 0.8 - 0.4));
        const elbow = from.clone().lerp(at, 0.55);
        elbow.y -= from.distanceTo(at) * 0.08;
        const thick = o.trunk * 0.32;
        builder.tube([from, elbow, at], [thick, thick * 0.6, thick * 0.2], 4, 0.55, 0.5);
      }
      const count = Math.max(4, Math.round(o.cards * fraction * (size / o.puffSize) ** 1.2));
      const right = new Vector3();
      const outward = new Vector3();
      for (let i = 0; i < count; i++) {
        const y = 1 - (2 * (i + 0.5)) / count;
        const a = i * 2.39996 + cardRandom() * 0.9;
        const r = Math.sqrt(1 - y * y);
        outward.set(Math.cos(a) * r, y * o.flat, Math.sin(a) * r);
        const place = at.clone().addScaledVector(outward, size * (0.2 + 0.65 * cardRandom()));
        // Shoots grow away from their branch, but slantwise: one that points
        // straight at the viewer would show only its edge.
        const up = outward
          .clone()
          .normalize()
          .multiplyScalar(0.75)
          .add(new Vector3(cardRandom() - 0.5, cardRandom() - 0.35, cardRandom() - 0.5).multiplyScalar(1.7));
        up.y -= (o.droop ?? 0.12) * 1.6;
        up.normalize();
        right
          .set(cardRandom() - 0.5, (cardRandom() - 0.5) * 0.8, cardRandom() - 0.5)
          .cross(up)
          .normalize();
        const width = o.card * enlarge * (0.7 + 0.55 * cardRandom());
        const foot = place.addScaledVector(up, -width * 0.3);
        const normalAt = (p: Vector3) => {
          const n = p.clone().sub(at).normalize();
          const whole = p.clone().sub(centre);
          whole.y *= o.radius / half;
          return n.multiplyScalar(0.55).add(whole.normalize().multiplyScalar(0.7)).normalize();
        };
        const inside = new Vector3(
          place.x / o.radius,
          (place.y - centre.y) / half,
          place.z / o.radius,
        ).length();
        // Deep inside and on the undersides it is dark.
        const daylight =
          (0.2 + 0.8 * Math.min(inside, 1) ** 1.6) * (0.62 + 0.38 * (outward.y * 0.5 + 0.5));
        builder.card(
          foot,
          right.multiplyScalar(width),
          up.multiplyScalar(width),
          normalAt,
          daylight,
          0.5 + 0.5 * Math.min(inside, 1),
        );
      }
    }
    return builder.build();
  };

  const near = make(1, 1, o.trunk > 0.1 ? 9 : 4, true);
  const middle = make(0.27, 1.75, 5, false);
  const hull = new SphereGeometry(1, 7, 5);
  hull.scale(o.radius * 0.92, half * 0.95, o.radius * 0.92);
  hull.translate(0, centre.y, 0);
  return finish(near, middle, hull, o);
};

interface ConiferOptions {
  seed: number;
  height: number;
  radius: number;
  /** An even number: from afar half of them are drawn. */
  whorls: number;
  /** Branches per whorl. */
  twigs: number;
  /** How uneven the whorls are, 0 to 1: gaps show the sky. */
  sparse: number;
  /** Widest a branch gets. */
  width: number;
  leaf: [Color, Color];
  bark: Color;
}

const conifer = (o: ConiferOptions) => (): TreeModel => {
  const { height, radius } = o;
  const skirt = 1.2;
  const make = (whorls: number, perWhorl: number, broad: number, sides: number) => {
    const random = randomStream(o.seed);
    const builder = new Builder();
    const trunk = [-0.6, 3, 8, 13, 17 - 0.3].map((y) => new Vector3(0, y < 0 ? y : (y * height) / 17, 0));
    builder.tube(trunk, [0.36, 0.25, 0.17, 0.09, 0.02], sides, 0.5, 0.2);
    for (let w = 0; w < whorls; w++) {
      const t = w / (whorls - 1);
      const y = skirt + (height - skirt - 0.5) * t ** 0.92;
      const reach = radius * (1 - t) ** 0.85 * (0.85 + 0.3 * random()) * (1 - o.sparse * 0.8 * random()) + 0.28;
      const count = Math.max(4, Math.round(perWhorl * (1 - 0.45 * t)));
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + w * 1.1 + random() * 0.5;
        // Lower branches hang, the top ones reach up.
        const lift = -0.42 + 0.95 * t + (random() - 0.5) * 0.18;
        const out = new Vector3(Math.cos(a), lift, Math.sin(a)).normalize();
        // Alternately lying flat and standing up, so no side looks through the tree.
        const roll = (i + w) % 3 !== 0 ? (random() - 0.5) * 0.9 : 1 + random();
        const right = new Vector3(-Math.sin(a), roll, Math.cos(a))
          .projectOnPlane(out)
          .normalize();
        const length = reach * (0.85 + 0.3 * random());
        const width = Math.min(length * 0.75, o.width) * broad;
        const normalAt = (p: Vector3) =>
          new Vector3(p.x, 0.7 * Math.hypot(p.x, p.z) + 0.4, p.z).normalize();
        builder.card(
          new Vector3(0, y, 0),
          right.multiplyScalar(width),
          out.multiplyScalar(length),
          normalAt,
          0.5 + 0.45 * random(),
          0.35 + 0.4 * t,
        );
      }
    }
    // Branches start dark at the trunk and are in full light at their tips.
    const geometry = builder.build();
    const part = geometry.getAttribute('part');
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < part.count; i++) {
      if (part.getZ(i) === 1) part.setX(i, part.getX(i) * (0.38 + 0.72 * uv.getY(i)));
    }
    return geometry;
  };
  const near = make(o.whorls, o.twigs, 1, 8);
  const middle = make(o.whorls / 2, Math.round(o.twigs * 0.6), 1.6, 5);
  const hull = new CylinderGeometry(0.05, radius * 0.85, height - skirt, 7, 1);
  hull.translate(0, skirt + (height - skirt) / 2, 0);
  return finish(near, middle, hull, {
    height,
    radius,
    foliage: 'needles',
    dense: Math.max(1 - 2.2 * o.sparse, 0),
    leaf: o.leaf,
    bark: o.bark,
  });
};

function finish(
  near: BufferGeometry,
  middle: BufferGeometry,
  hull: BufferGeometry,
  { foliage, dense = foliage === 'tufts' ? 0.2 : 0, leaf, bark }: Pick<TreeModel, 'foliage' | 'leaf' | 'bark'> &
    Partial<Pick<TreeModel, 'dense'>> & { height: number; radius: number },
): TreeModel {
  // Leaves reach past the nominal crown: measure what was really built.
  const position = near.getAttribute('position');
  let height = 0;
  let radius = 0;
  for (let i = 0; i < position.count; i++) {
    height = Math.max(height, position.getY(i));
    radius = Math.max(radius, Math.hypot(position.getX(i), position.getZ(i)));
  }
  let underside = height;
  for (let i = 0; i < position.count; i++) {
    if (Math.hypot(position.getX(i), position.getZ(i)) > radius / 2) {
      underside = Math.min(underside, position.getY(i));
    }
  }
  underside = Math.max(underside, 0);
  return { near, middle, hull, height, radius, underside, foliage, dense, leaf, bark };
}
