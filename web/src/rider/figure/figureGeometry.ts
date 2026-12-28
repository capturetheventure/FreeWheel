import { BufferAttribute, BufferGeometry, Uint8BufferAttribute, Vector3 } from 'three/webgpu';
import { atOnce } from '../../world/slices';
import { indexAttribute, rod, sweep, type Shape } from '../mesh/builder';
import type { BodyMeasurements } from '../rig/body';
import { fitBike } from '../rig/bikeFit';
import { BONES, type BoneName, type Pose } from '../rig/pose';
import {
  bodyShape,
  brimField,
  clothThickness,
  faceFlush,
  fingerField,
  garmentFields,
  type GarmentFields,
  hairField,
  handShape,
  headShape,
  helmetShape,
  shoeShape,
  onSurface,
  soleAt,
  localPoint,
  ramp,
  type Region,
  type Shapes,
} from './anatomy';
import { FOLD_HEIGHT, foldAt } from './cloth';
import { near, solidDistance, type Solid } from './solid';
import { meshingSolid } from './surface';
import { clothPlace, creases, GIRTH, type Creases } from './tailoring';

/** What a vertex belongs to; the material colours each its own way. */
export const PART = {
  trunk: 0, head: 1, helmet: 2, shoe: 3, glove: 4, dark: 5, lens: 6, arm: 7, leg: 8,
} as const;
type Part = (typeof PART)[keyof typeof PART];

/** Nothing to see of the second colour. */
const NONE = -0.03;

/** Beyond this far from an edge, only the side matters. In metres. */
const REACH = 0.03;

/** Cell sizes in metres. Smaller than this costs vertices nobody sees. */
const CELL = { body: 0.012, head: 0.0068, hand: 0.006, shoe: 0.0058, helmet: 0.0065 };

/**
 * The rider's body and clothes as one skinned mesh in the rest pose.
 * Attributes beside the usual ones:
 * - `part`: x is the PART, y how far (m) into that part's second colour, such
 *   as the band on the jersey, the sole of the shoe or a bare finger,
 * - `cloth`: how far (m) into the jersey, the shorts and the socks; on other
 *   parts, the place in the bone's own directions instead, for drawing on,
 * - `weave`: the place on the unpicked cloth, how open it is to the sky (1 is
 *   fully), and how far into the sleeve,
 * - `fold`: the place on the pattern of folds, the depth of folds that are
 *   always there, and of those a raised thigh adds. Bare skin has the redness
 *   of the blood below it in place of the depth.
 * Signed distances, not colours, so that edges are sharp at any size.
 */
export function buildFigure(body: BodyMeasurements, rest: Pose): BufferGeometry {
  return atOnce(buildingFigure(body, rest));
}

/** The same, as work that can be interrupted: in one go it takes over half a second. */
export function* buildingFigure(body: BodyMeasurements, rest: Pose): Work<BufferGeometry> {
  const s = body.heightM / 1.8;
  const out = new FigureBuilder();
  const mesh = (shapes: Shapes, cell: number) => meshingSolid(shapes.solid, shapes.bounds, cell * s);

  yield* addBody(out, body, rest);
  out.endBody();

  const head = headShape(body, rest);
  const headMesh = yield* mesh(head, CELL.head);
  yield* out.add(headMesh, PART.head, yield* weigh(head.solid, headMesh, 0.02 * s), (_, p) => {
    const second = limit(hairField(body, rest, p));
    // Shade under the helmet, and between chin and collar.
    const q = localPoint(rest, 'head', p, p).divideScalar(s);
    const shade = 0.5 * ramp((q.y - 0.02) / 0.05) + 0.55 * ramp((-0.02 - q.y) / 0.06) * ramp((q.z + 0.05) / 0.07);
    return {
      second, cloth: q.toArray(), weave: [q.x + 0.7 * q.z, q.y, 1 - shade, NONE],
      fold: [0, 0, faceFlush(q), 0],
    };
  });

  for (const side of ['L', 'R'] as const) {
    const hand = handShape(body, rest, side);
    const handMesh = yield* mesh(hand, CELL.hand);
    const open = yield* openness(hand.solid, handMesh, s);
    const sign = side === 'R' ? 1 : -1;
    yield* out.add(handMesh, PART.glove, `hand${side}`, (vertex, p) => {
      const second = limit(fingerField(body, rest, side, p));
      const q = localPoint(rest, `hand${side}`, p, p).divideScalar(s);
      return {
        second, cloth: [q.x * sign, q.y, q.z],
        // The palm and the inside of the fingers lie on the hood.
        weave: [q.x + 0.5 * q.z, q.y, open[vertex]! * (1 - 0.6 * ramp((-0.02 - q.z) / 0.03)), NONE],
        fold: [q.x, q.y, 0.7, 0],
      };
    });
    yield* addShoe(out, body, rest, side);
  }

  yield* addHeadgear(out, body, rest);
  return out.build();
}

/** Trunk, arms and legs with what is worn on them. */
function* addBody(out: FigureBuilder, body: BodyMeasurements, rest: Pose): Work<void> {
  const s = body.heightM / 1.8;
  const p = new Vector3();
  const { solid, bounds } = bodyShape(body, rest);
  const mesh = yield* meshingSolid(solid, bounds, CELL.body * s);
  const weights = yield* weigh(solid, mesh, 0.016 * s);
  const open = yield* openness(solid, mesh, s);
  const { saddle } = fitBike(body);

  const worn: GarmentFields[] = [];
  for (let i = 0; i < open.length; i++) {
    if (i % 256 === 0) yield;
    worn.push(garmentFields(body, rest, p.fromArray(mesh.positions, i * 3)));
  }
  // The jersey hangs over the hips in one piece with the back.
  const cut = yield* cutCloth(body, rest, mesh, worn.map(({ region, jersey }) =>
    region === 'thigh' && jersey > -0.012 * s ? 'trunk' : region));
  const shape: Shape = { positions: [], normals: [], indices: cut.indices };
  const folds: Creases[] = [];
  const shade: number[] = [];
  // Doubled vertices must stay together: the first of them says how thick the cloth is.
  const lifts = new Map<number, number>();
  for (const [i, source] of cut.sources.entries()) {
    if (i % 256 === 0) yield;
    const fields = worn[source]!;
    p.fromArray(mesh.positions, source * 3);
    const garment = fields.jersey > 0 ? 'jersey' : fields.shorts > 0 ? 'shorts' : 'socks';
    const fold = creases(body, cut.regions[i]!, garment, fields[garment] / s, p, cut.places[i]!);
    folds.push(fold);
    let lift = lifts.get(source);
    if (lift === undefined) {
      const crease = fields[garment] > 0 ? foldAt(fold.u, fold.v) * fold.still * FOLD_HEIGHT * s : 0;
      lifts.set(source, (lift = clothThickness(body, fields) + crease));
    }
    for (let k = 0; k < 3; k++) {
      shape.normals.push(mesh.normals[source * 3 + k]!);
      shape.positions.push(mesh.positions[source * 3 + k]! + mesh.normals[source * 3 + k]! * lift);
    }
    // What sits on the saddle gets no light, from a hand's breadth round it.
    const nose = Math.min(Math.max(p.z, saddle.z - 0.17), saddle.z + 0.09);
    const gap = Math.hypot(Math.max(Math.abs(p.x) - 0.05 * s, 0), p.y - saddle.y, p.z - nose) / s;
    // A bent joint hides itself only while it is bent: bare skin never gets that dark.
    const bare = Math.max(fields.jersey, fields.shorts, fields.socks) < 0;
    shade.push((bare ? 0.55 + 0.45 * open[source]! : open[source]!) * (1 - 0.8 * Math.exp(-((gap / 0.045) ** 2))));
  }
  yield* out.addWith(shape, (i) => PARTS[cut.regions[i]!], cut.sources.map((i) => weights[i]!), (i) => {
    // Steep fields overshoot at the outline, where pixels lie half off a triangle.
    const fields = worn[cut.sources[i]!]!;
    const covered = Math.max(fields.jersey, fields.shorts, fields.socks) > -0.006;
    const fold = folds[i]!;
    const { still, hip } = covered ? fold : { still: flush(body, rest, p.fromArray(shape.positions, i * 3)), hip: 0 };
    return {
      second: limit(fields.accent),
      cloth: [limit(fields.jersey), limit(fields.shorts), limit(fields.socks)],
      weave: [...cut.places[i]!, shade[i]!, limit(fields.armhole)],
      fold: [fold.u, fold.v, still, hip],
    };
  });
}

const PARTS: Record<Region, Part> = {
  trunk: PART.trunk, arm: PART.arm, thigh: PART.leg, shin: PART.leg,
};

/** Skin is redder where bone lies close below it: knees, elbows, ankles. */
function flush(body: BodyMeasurements, rest: Pose, p: Vector3): number {
  const s = body.heightM / 1.8;
  const side = p.x >= 0 ? 'R' : 'L';
  let most = 0;
  for (const [bone, reach] of [[`shin${side}`, 0.075], [`forearm${side}`, 0.055], [`hand${side}`, 0.05], [`foot${side}`, 0.06]] as const) {
    const q = localPoint(rest, bone, p, probe);
    const bony = bone.startsWith('shin') || bone.startsWith('fore') ? ramp(q.z / (0.03 * s)) : 0.5;
    most = Math.max(most, 0.5 * bony * Math.exp(-((q.length() / (reach * s)) ** 2)));
  }
  return most;
}
const probe = new Vector3();

interface Cut {
  /** The vertex of the uncut mesh each vertex comes from. */
  sources: number[];
  regions: Region[];
  places: [number, number][];
  indices: number[];
}

/**
 * Gives every triangle a place on one piece of cloth. Vertices on the border
 * between pieces, or where the way round a limb closes, are doubled.
 */
function* cutCloth(body: BodyMeasurements, rest: Pose, mesh: Shape, regionOf: Region[]): Work<Cut> {
  const cut: Cut = { sources: [], regions: [], places: [], indices: [] };
  const made = new Map<number, number>();
  const places = new Map<number, [number, number]>();
  const kinds = Object.keys(PARTS) as Region[];
  const keyOf = (vertex: number, region: Region) => vertex * kinds.length + kinds.indexOf(region);
  const p = new Vector3();
  const place = (vertex: number, region: Region) => {
    const key = keyOf(vertex, region);
    let found = places.get(key);
    if (!found) places.set(key, (found = clothPlace(body, rest, region, p.fromArray(mesh.positions, vertex * 3))));
    return found;
  };
  for (let i = 0; i < mesh.indices.length; i += 3) {
    if (i % 768 === 0) yield;
    const corners = [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!];
    const region = regionOf[corners[0]!]!;
    const round = 2 * Math.PI * GIRTH[region];
    const first = place(corners[0]!, region)[0];
    for (const corner of corners) {
      const [u, v] = place(corner, region);
      const turns = Math.round((first - u) / round);
      const key = keyOf(corner, region) * 3 + turns + 1;
      let vertex = made.get(key);
      if (vertex === undefined) {
        vertex = cut.sources.length;
        made.set(key, vertex);
        cut.sources.push(corner);
        cut.regions.push(region);
        cut.places.push([u + turns * round, v]);
      }
      cut.indices.push(vertex);
    }
  }
  return cut;
}

/**
 * How much of the sky each vertex sees past the solid itself, 0 to 1: how
 * much less far away the surface is than it would be if it were flat.
 */
function* openness(solid: Solid, mesh: Shape, s: number): Work<number[]> {
  const open: number[] = [];
  const plain: Solid = { groups: solid.groups };
  // Neighbours look at the same few parts of the body.
  const cell = 0.1 * s;
  const reachable = 0.075 * s + (cell * Math.sqrt(3)) / 2;
  const nearby = new Map<string, Solid>();
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (i % 384 === 0) yield;
    const [cx, cy, cz] = [0, 1, 2].map((k) => Math.floor(mesh.positions[i + k]! / cell)) as [number, number, number];
    const key = `${cx},${cy},${cz}`;
    let around = nearby.get(key);
    if (!around) {
      around = near(plain, (cx + 0.5) * cell, (cy + 0.5) * cell, (cz + 0.5) * cell, reachable);
      nearby.set(key, around);
    }
    let hidden = 0;
    for (const [reach, weight] of [[0.022, 0.5], [0.075, 0.75]] as const) {
      const d = solidDistance(
        around,
        mesh.positions[i]! + mesh.normals[i]! * reach * s,
        mesh.positions[i + 1]! + mesh.normals[i + 1]! * reach * s,
        mesh.positions[i + 2]! + mesh.normals[i + 2]! * reach * s,
      );
      hidden += weight * Math.min(Math.max(1 - d / (reach * s) - 0.08, 0), 1);
    }
    open.push(Math.max(1 - hidden, 0.12));
  }
  return open;
}

/** An upper on a stiff carbon sole, tightened by two dials on its outer side. */
function* addShoe(out: FigureBuilder, body: BodyMeasurements, rest: Pose, side: 'L' | 'R'): Work<void> {
  const s = body.heightM / 1.8;
  const foot = `foot${side}` as const;
  const { position, quaternion } = rest[foot];
  const right = new Vector3(1, 0, 0).applyQuaternion(quaternion).x * (side === 'R' ? 1 : -1) > 0 ? 1 : -1;
  /** In metres of a 1.80 m rider: outward, forward, up. */
  const own = (x: number, y: number, z: number) => new Vector3(x * right, y, z).multiplyScalar(s);
  const placed = (p: Vector3) => p.applyQuaternion(quaternion).add(position);
  const fields = (second: number): Fields => (_, p) => {
    const q = localPoint(rest, foot, p, p).divideScalar(s);
    // Shade in the opening round the ankle.
    const shade = 0.6 * ramp((q.z + 0.012) / 0.02) * ramp((0.05 - q.y) / 0.02);
    return {
      second, cloth: [q.x * right, q.y, q.z],
      weave: [q.x, q.y, 1 - shade, NONE], fold: [0, 0, 0, 0],
    };
  };
  const shoe = shoeShape(body, rest, side);
  yield* out.add(yield* meshingSolid(shoe.solid, shoe.bounds, CELL.shoe * s), PART.shoe, foot, fields(NONE));

  const stations = Array.from({ length: 25 }, (_, i) => soleAt(body, i / 24));
  const across = new Vector3(right, 0, 0).applyQuaternion(quaternion);
  yield* out.add(
    sweep(stations.map(({ x, y, z }) => placed(own(x, y, z))), (t) => [soleAt(body, t).half * s, 0.0036 * s], { around: 16, square: 4, side: across }),
    PART.shoe, foot, fields(0.03),
  );
  // The cleat that holds it to the pedal.
  const under = soleAt(body, 0.72);
  yield* out.add(
    sweep([-0.026, 0.026].map((y) => placed(own(under.x, under.y + y, under.z - 0.0065))), () => [0.021 * s, 0.0045 * s], { around: 8, square: 5, side: across }),
    PART.dark, foot,
  );
  for (const [y, r] of [[0.052, 0.0088], [0.089, 0.008]] as const) {
    const axis = placed(own(0.05, y + 0.012, 0.04)).sub(placed(own(0, y, -0.05))).normalize();
    const seat = onSurface(shoe.solid, placed(own(0.05, y + 0.012, 0.04)), placed(own(0, y, -0.05)));
    yield* out.add(
      rod(seat.clone().addScaledVector(axis, -0.003 * s), seat.clone().addScaledVector(axis, 0.0042 * s), r * s, r * 0.86 * s, 16),
      PART.dark, foot,
    );
  }
}

/** Helmet, glasses and straps alone, for a body that comes without. */
export function* buildingHeadgear(body: BodyMeasurements, rest: Pose): Work<BufferGeometry> {
  const out = new FigureBuilder();
  yield* addHeadgear(out, body, rest);
  return out.build();
}

function* addHeadgear(out: FigureBuilder, body: BodyMeasurements, rest: Pose): Work<void> {
  const s = body.heightM / 1.8;
  const shapes = helmetShape(body, rest);
  const helmet = yield* meshingSolid(shapes.solid, shapes.bounds, CELL.helmet * s);
  yield* out.add(helmet, PART.helmet, 'head', (_, p) => {
    const second = limit(brimField(body, rest, p));
    const q = localPoint(rest, 'head', p, p).divideScalar(s);
    return { second, cloth: q.toArray(), weave: [q.x, q.z, 1, NONE], fold: [0, 0, 0, 0] };
  });

  // --- Glasses and straps, in the head's own directions (x to the rider's left) ---
  const { position, quaternion } = rest.head;
  const onHead = (x: number, y: number, z: number) =>
    new Vector3(x, y, z).multiplyScalar(s).applyQuaternion(quaternion).add(position);
  const face = headShape(body, rest).solid;
  const front = new Vector3(0, 0, 1).applyQuaternion(quaternion);
  const brow = Array.from({ length: 17 }, (_, i) => {
    const a = (i / 16 - 0.5) * 2.5;
    return onHead(0.079 * Math.sin(a), 0.05, 0.022 + 0.086 * Math.cos(a));
  });
  // A shield: tall over the eyes, notched for the nose, narrow at the temples.
  const height = (t: number) => {
    const x = Math.abs(t - 0.5) * 2;
    return s * (0.021 - 0.008 * x ** 3 - 0.005 * Math.exp(-((x / 0.1) ** 2)));
  };
  // A frame along its upper edge.
  const edge = brow.map((p, i) => p.clone().addScaledVector(new Vector3(0, 1, 0).applyQuaternion(quaternion), height(i / 16)));
  yield* out.add(sweep(edge, () => [0.0021 * s, 0.0021 * s], { around: 6 }), PART.dark, 'head');
  yield* out.add(sweep(brow, (t) => [height(t), s * 0.0014], { around: 10, side: new Vector3(0, 1, 0) }), PART.lens, 'head');
  for (const x of [-1, 1]) {
    yield* out.add(sweep([onHead(0.075 * x, 0.053, 0.05), onHead(0.083 * x, 0.051, -0.008)], () => [0.0022 * s, 0.0032 * s], { around: 6 }), PART.dark, 'head');
    // The strap lies on the skin, whatever shape the face has.
    const middle = onHead(0, 0.02, 0.028);
    const strap = [
      [0.079, 0.07, 0.018], [0.077, 0.045, 0.017], [0.074, 0.02, 0.018], [0.068, -0.003, 0.022], [0.057, -0.022, 0.03],
      [0.042, -0.037, 0.04], [0.021, -0.047, 0.05], [0, -0.05, 0.054],
    ].map(([a, b, c]) => {
      const away = onHead(a! * x, b!, c!).sub(middle);
      const skin = onSurface(face, middle.clone().addScaledVector(away, 1.7), middle);
      return skin.addScaledVector(away.normalize(), 0.0012 * s);
    });
    yield* out.add(sweep(strap, () => [0.0014 * s, 0.006 * s], { around: 6, side: front }), PART.dark, 'head');
  }
}

/** Lets the page breathe wherever it yields. */
type Work<T> = Generator<void, T>;

const limit = (field: number) => Math.max(Math.min(field, REACH), -REACH);

type Weights = [bone: number, weight: number][][];

/**
 * How much each bone moves each vertex: mostly the nearest one, blending over
 * about `softness` where two are equally near, which is at the joints.
 */
function* weigh(solid: Solid, mesh: Shape, softness: number): Work<Weights> {
  const parts = solid.groups.flatMap((group) => group.parts);
  const bones = [...new Set(parts.map(({ bone }) => bone))];
  const slots = parts.map(({ bone }) => bones.indexOf(bone));
  const nearest = new Float64Array(bones.length);
  const weights: Weights = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    if (i % 384 === 0) yield;
    const x = mesh.positions[i]!;
    const y = mesh.positions[i + 1]!;
    const z = mesh.positions[i + 2]!;
    nearest.fill(Infinity);
    let best = Infinity;
    for (let k = 0; k < parts.length; k++) {
      const d = parts[k]!.primitive.distance(x, y, z);
      const slot = slots[k]!;
      if (d < nearest[slot]!) nearest[slot] = d;
      if (d < best) best = d;
    }
    const pulls: [number, number][] = [];
    nearest.forEach((d, slot) => {
      const weight = Math.exp(-(d - best) / softness);
      if (weight > 0.001) pulls.push([bones[slot]!, weight]);
    });
    weights.push(pulls.sort((a, b) => b[1] - a[1]).slice(0, 4));
  }
  return weights;
}

type Four = [number, number, number, number];
interface VertexFields {
  second: number;
  cloth: [number, number, number];
  weave: Four;
  fold: Four;
}
/** `p` is the vertex; it may be written to. */
type Fields = (vertex: number, p: Vector3) => VertexFields;

const PLAIN: VertexFields = {
  second: NONE, cloth: [NONE, NONE, NONE], weave: [0, 0, 1, NONE], fold: [0, 0, 0, 0],
};

class FigureBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly indices: number[] = [];
  private readonly parts: number[] = [];
  private readonly cloth: number[] = [];
  private readonly weave: number[] = [];
  private readonly folds: number[] = [];
  private readonly skinIndex: number[] = [];
  private readonly skinWeight: number[] = [];
  /** Indices up to here belong to the body and its clothes. */
  private bodyEnd = 0;

  /** Everything so far is body, everything after it isn't. */
  endBody(): void {
    this.bodyEnd = this.indices.length;
  }

  *add(shape: Shape, part: Part, bones: BoneName | Weights, fields?: Fields): Work<void> {
    yield* this.addWith(shape, () => part, bones, fields);
  }

  *addWith(shape: Shape, partOf: (vertex: number) => Part, bones: BoneName | Weights, fields?: Fields): Work<void> {
    const base = this.positions.length / 3;
    const count = shape.positions.length / 3;
    const p = new Vector3();
    for (const v of shape.positions) this.positions.push(v);
    for (const v of shape.normals) this.normals.push(v);
    for (const i of shape.indices) this.indices.push(base + i);
    for (let i = 0; i < count; i++) {
      if (i % 256 === 0) yield;
      const { second, cloth, weave, fold } = fields?.(i, p.fromArray(shape.positions, i * 3)) ?? PLAIN;
      this.parts.push(partOf(i), second);
      this.cloth.push(...cloth);
      this.weave.push(...weave);
      this.folds.push(...fold);
      const weights: [number, number][] =
        typeof bones === 'string' ? [[BONES.indexOf(bones), 1]] : bones[i]!;
      const total = weights.reduce((sum, [, w]) => sum + w, 0);
      // Bytes that add up to exactly 255: anything else would shrink the body.
      const bytes = weights.map(([, w]) => Math.round((w / total) * 255));
      bytes[0]! += 255 - bytes.reduce((sum, b) => sum + b, 0);
      for (let k = 0; k < 4; k++) {
        this.skinIndex.push(weights[k]?.[0] ?? 0);
        this.skinWeight.push(bytes[k] ?? 0);
      }
    }
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    const floats = (name: string, data: number[], size: number) =>
      geometry.setAttribute(name, new BufferAttribute(new Float32Array(data), size));
    floats('position', this.positions, 3);
    floats('normal', this.normals, 3);
    floats('part', this.parts, 2);
    floats('cloth', this.cloth, 3);
    floats('weave', this.weave, 4);
    floats('fold', this.folds, 4);
    geometry.setAttribute('skinIndex', new Uint8BufferAttribute(this.skinIndex, 4));
    geometry.setAttribute('skinWeight', new Uint8BufferAttribute(this.skinWeight, 4, true));
    geometry.setIndex(indexAttribute(this.indices, this.positions.length / 3));
    // One group for each of the figure's materials.
    if (this.bodyEnd > 0) geometry.addGroup(0, this.bodyEnd, 0);
    geometry.addGroup(this.bodyEnd, this.indices.length - this.bodyEnd, 1);
    return geometry;
  }
}
