import {
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardNodeMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
  type BufferGeometry,
  type Node,
} from 'three/webgpu';
import {
  Fn,
  attribute,
  cameraPosition,
  float,
  length,
  max,
  mix,
  normalWorldGeometry,
  normalize,
  positionWorld,
  sin,
  smoothstep,
  texture,
  uv,
  varying,
  vec2,
  vec3,
} from 'three/tsl';
import { emptySample, type Route } from '../../route/route';
import { CLEAR, clearances, ROAD_CLEARANCE, type Clearances } from '../dimensions';
import type { Biome } from '../biomes/biome';
import type { Ground } from '../ground';
import { toView } from '../materials';
import { hash2, noise2 } from '../noise';
import { vergeHeight } from '../road';
import { SHADOW_LAYERS } from '../shadows';
import type { WorldTextures } from '../textures';
import { addBuilding } from './buildings';
import { addDeck } from './decks';
import { local } from './farmyard';
import { fillKangaroo } from './kangarooSign';
import type { Post, RoadsidePlan, Sign, Spot, Stretch } from './plan';
import { ShapeBuilder, SURFACE } from './shapes';
import { addThing, addTrack } from './yard';

/** Everything beside the road is built and dropped in stretches this long. */
const SECTION = 400;
const VIEW_DISTANCE = 2300;
const KEEP_DISTANCE = 2900;
/** Built before a world is shown. */
const IMMEDIATE_DISTANCE = 500;

const WHITE = new Color(0xe6e5df);
const BLACK = new Color(0x1a1b1c);
const RED = new Color(0xb3261c);
const REFLECTOR = new Color(0xd8d3c4);
const CONCRETE = new Color(0xa8a49b);
const GALVANISED = new Color(0x9ea3a6);
const OLD_WOOD = new Color(0x857968);
const STRAW = new Color(0xc2a75e);
const LARCH_WOOD = new Color(0x8b7760);

/** What everything beside one road has in common. */
interface Site {
  route: Route;
  ground: Ground;
  clear: Clearances;
  stone: { rock: Color; wall: Color };
  gravel: Color;
  posts: Biome['roadside']['posts'];
  warnings: Biome['roadside']['warnings'];
  /** Height of the ground at a spot beside the road, on the verge or past it. */
  footing(spot: Spot, across: number): number;
}

interface Section {
  middle: Vector3;
  from: number;
  to: number;
  group: Group | null;
}

export function createRoadside(route: Route, ground: Ground, plan: RoadsidePlan, textures: WorldTextures) {
  const object = new Group();
  object.name = 'roadside';
  const material = createRoadsideMaterial(textures);
  const { road: { halfWidth, gravel }, roadside: { stone, posts, warnings } } = ground.biome;
  const site: Site = {
    route,
    ground,
    clear: clearances(halfWidth),
    stone: { rock: new Color(stone.rock), wall: new Color(stone.wall) },
    gravel: new Color(gravel[1]),
    posts,
    warnings,
    footing: (spot, across) => spot.y + Math.max(-ROAD_CLEARANCE, vergeHeight(across, halfWidth)),
  };
  const rocks = [...[0, 1, 2].map(createRock), createMound()];
  const bale = createBale();
  // Too small to see, but it has the shaders for signs compiled with the first
  // frame, and not in the middle of the ride when the first one appears.
  const speck = createSignFace({ x: 0, y: 0, z: 0, heading: 0, at: 0, kind: 'distance', text: '' }, new Vector3(), site);
  speck.scale.setScalar(1e-6);
  speck.frustumCulled = false;
  object.add(speck);

  const count = Math.max(1, Math.ceil(route.length / SECTION));
  const sections: Section[] = [];
  for (let i = 0; i < count; i++) {
    const s = route.sample(Math.min((i + 0.5) * SECTION, route.length));
    sections.push({
      middle: new Vector3(Math.round(s.east), Math.round(s.elevation), Math.round(-s.north)),
      from: i * SECTION,
      to: Math.min((i + 1) * SECTION, route.length + 0.01),
      group: null,
    });
  }

  /** The ground around something, in its own frame. */
  const footingOf = (spot: Spot) => (u: number, v: number) => {
    const [x, z] = local(spot, u, v);
    return ground.height(x, z) - spot.y;
  };

  function build(section: Section): Group {
    const { middle, from, to } = section;
    const here = <T extends Spot>(spots: readonly T[]) => spots.filter((s) => s.at >= from && s.at < to);
    const parts = (stretches: readonly Stretch[]) =>
      stretches
        .map((s) => ({ ...s, from: Math.max(s.from, from), to: Math.min(s.to, to) }))
        .filter((s) => s.to - s.from > 1);
    const shapes = new ShapeBuilder(middle);

    for (const spot of here(plan.posts)) addPost(shapes, site, spot);
    for (const { turn, ...spot } of here(plan.chevrons)) addChevron(shapes, site, spot, turn);
    for (const rail of plan.rails) {
      if (rail.to <= from || rail.from >= to) continue;
      BARRIERS[rail.kind](shapes, site, rail, from, to);
    }
    for (const fence of parts(plan.fences)) addFence(shapes, site, fence);
    for (const wall of parts(plan.walls)) addWall(shapes, site, wall);
    for (const deck of plan.decks) if (deck.from >= from && deck.from < to) addDeck(shapes, route, ground, deck, CONCRETE);
    for (const wall of parts(plan.retaining)) addRetainingWall(shapes, site, wall);
    for (const building of here(plan.buildings)) addBuilding(shapes, building, footingOf(building));
    for (const thing of here(plan.things)) addThing(shapes, thing, footingOf(thing));
    for (const track of plan.tracks) if (track.at >= from && track.at < to) addTrack(shapes, track, site.gravel, ground.height);
    for (const pavement of plan.pavements) addPavement(shapes, site, pavement, from, to);
    for (const rock of here(plan.rocks)) {
      const shape = rocks[rock.shape]!;
      const tint = site.stone.rock.clone().multiplyScalar(0.85 + 0.3 * hash2(Math.round(rock.x), Math.round(rock.z), 3));
      shapes.stand(rock.x, rock.y, rock.z, rock.heading);
      shapes.mesh(shape.points, shape.normals, shape.index, rock.size, tint, SURFACE.stone);
    }
    for (const spot of here(plan.bales)) {
      shapes.stand(spot.x, spot.y, spot.z, spot.heading);
      shapes.mesh(bale.points, bale.normals, bale.index, 1, STRAW, SURFACE.straw);
    }
    const signs = here(plan.signs);
    for (const sign of signs) addSignPoles(shapes, site, sign);

    const group = new Group();
    group.position.copy(middle);
    if (!shapes.empty) {
      const mesh = new Mesh(shapes.build(), material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.layers.enable(SHADOW_LAYERS.middle);
      mesh.layers.enable(SHADOW_LAYERS.far);
      group.add(mesh);
    }
    signs.forEach((sign) => group.add(createSignFace(sign, middle, site)));
    return group;
  }

  function discard(mesh: Mesh<BufferGeometry, MeshStandardNodeMaterial>): void {
    mesh.geometry.dispose();
    if (mesh.material === material) return;
    mesh.material.map?.dispose();
    mesh.material.dispose();
  }

  function drop(section: Section): void {
    if (!section.group) return;
    object.remove(section.group);
    for (const mesh of section.group.children) discard(mesh as Mesh<BufferGeometry, MeshStandardNodeMaterial>);
    section.group = null;
  }

  return {
    object,
    /** Counts changes, so shadow maps know when to redraw. */
    version: 0,
    update(rider: Vector3): void {
      let built = false;
      for (const section of sections) {
        const distance = Math.hypot(section.middle.x - rider.x, section.middle.z - rider.z);
        if (section.group) {
          if (distance > KEEP_DISTANCE) drop(section);
        } else if (distance < VIEW_DISTANCE && !built) {
          section.group = build(section);
          object.add(section.group);
          built = true;
          this.version++;
        }
      }
    },
    /** Whether all that is close to the rider is there. */
    ready: (rider: Vector3) =>
      sections.every(
        ({ group, middle }) => group || Math.hypot(middle.x - rider.x, middle.z - rider.z) >= IMMEDIATE_DISTANCE,
      ),
    dispose(): void {
      for (const section of sections) drop(section);
      discard(speck);
      material.dispose();
    },
  };
}

// --- Things -------------------------------------------------------------------

function addPost(shapes: ShapeBuilder, { clear, footing, posts }: Site, spot: Post): void {
  const y = footing(spot, clear.post);
  shapes.stand(spot.x, y, spot.z, spot.heading);
  if (spot.tall) {
    // A snow pole: a peeled trunk with painted bands, never quite upright.
    const lean = (hash2(Math.round(spot.x), Math.round(spot.z), 9) - 0.5) * 0.12;
    const at = (h: number) => new Vector3(spot.x + lean * h, y + h, spot.z + lean * 0.6 * h);
    const bands = [[-0.4, 1.5, OLD_WOOD], [1.5, 1.85, RED], [1.85, 2.2, WHITE], [2.2, 2.55, RED]] as const;
    for (const [from, to, tint] of bands) shapes.bar(at(from), at(to), 0.075, 0.075, tint, tint === OLD_WOOD ? SURFACE.wood : SURFACE.paint);
    return;
  }
  if (posts === 'plain') {
    shapes.box(0, -0.3, 0, 0.11, 1.32, 0.05, WHITE, SURFACE.paint);
    shapes.box(0, 0.8, 0, 0.07, 0.12, 0.06, RED, SURFACE.paint);
    return;
  }
  shapes.box(0, -0.3, 0, 0.12, 1.02, 0.1, WHITE, SURFACE.paint);
  shapes.box(0, 0.72, 0, 0.124, 0.18, 0.104, BLACK, SURFACE.paint);
  shapes.box(0, 0.75, 0, 0.05, 0.12, 0.112, REFLECTOR, SURFACE.paint);
  shapes.box(0, 0.9, 0, 0.12, 0.08, 0.1, WHITE, SURFACE.paint);
}

function addChevron(shapes: ShapeBuilder, { clear, footing }: Site, spot: Spot, turn: number): void {
  // Turned a little towards the traffic coming round the bend.
  shapes.stand(spot.x, footing(spot, clear.sign), spot.z, spot.heading - turn * 0.25);
  for (const x of [-0.3, 0.3]) shapes.box(x, -0.4, -0.05, 0.06, 1.9, 0.06, GALVANISED, SURFACE.metal);
  shapes.box(0, 0.75, 0, 1.0, 0.75, 0.03, RED, SURFACE.paint);
  const z = 0.022;
  for (const x0 of [-0.36, 0.08]) {
    const p = (x: number, y: number) => [(x0 + x) * turn, 1.125 + y, z] as const;
    const upper = [p(0, 0.33), p(0.16, 0), p(0.32, 0), p(0.16, 0.33)] as const;
    const lower = [p(0, -0.33), p(0.16, -0.33), p(0.32, 0), p(0.16, 0)] as const;
    shapes.face(turn > 0 ? upper : [...upper].reverse(), WHITE, SURFACE.paint);
    shapes.face(turn > 0 ? lower : [...lower].reverse(), WHITE, SURFACE.paint);
  }
}

function addSignPoles(shapes: ShapeBuilder, { clear, footing }: Site, sign: Sign): void {
  shapes.stand(sign.x, footing(sign, clear.sign), sign.z, sign.heading);
  if (sign.kind === 'summit') {
    // A board between two larch posts.
    for (const x of [-1.05, 1.05]) shapes.box(x, -0.5, -0.09, 0.16, 3, 0.16, LARCH_WOOD, SURFACE.wood);
    return;
  }
  for (const x of sign.kind === 'distance' ? [-0.3, 0.3] : [0]) {
    shapes.box(x, -0.4, -0.04, 0.06, sign.kind === 'hairpin' ? 2.3 : 2.6, 0.06, GALVANISED, SURFACE.metal);
  }
}

/** Frames along the road for pulling a profile through. */
function framesAlong(
  route: Route,
  stretch: Stretch,
  across: number,
  spacing: number,
  height: (spot: Spot) => number,
) {
  const sample = emptySample();
  const steps = Math.max(1, Math.round((stretch.to - stretch.from) / spacing));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const at = stretch.from + ((stretch.to - stretch.from) * i) / steps;
    route.sample(at, sample);
    const outX = Math.cos(sample.heading) * stretch.side;
    const outZ = Math.sin(sample.heading) * stretch.side;
    const x = sample.east + outX * across;
    const z = -sample.north + outZ * across;
    const spot = { x, z, y: sample.elevation, heading: sample.heading, at };
    return { ...spot, y: height(spot), outX, outZ, lift: 1 };
  });
}

/** The usual steel beam with two ridges, on posts. */
const BEAM = [
  [0.02, 0.45], [-0.06, 0.49], [-0.06, 0.55], [0.0, 0.595], [0.0, 0.625], [-0.06, 0.67], [-0.06, 0.73], [0.02, 0.77],
] as const;

function addRail(shapes: ShapeBuilder, { route, clear, footing }: Site, rail: Stretch, from: number, to: number): void {
  const part = { ...rail, from: Math.max(rail.from, from), to: Math.min(rail.to, to) };
  if (part.to - part.from < 1) return;
  const frames = framesAlong(route, part, clear.rail, 2, (spot) => footing(spot, clear.rail));
  for (const frame of frames) {
    // Both ends slope into the ground.
    const fromEnd = Math.min(frame.at - rail.from, rail.to - frame.at);
    frame.lift = Math.min(1, fromEnd / 6 + 0.02);
  }
  shapes.sweep(frames, BEAM, GALVANISED, SURFACE.metal);
  frames.forEach((f, i) => {
    if (i % 2 !== 0 || f.lift < 0.5) return;
    shapes.stand(f.x + f.outX * 0.09, f.y, f.z + f.outZ * 0.09, f.heading);
    shapes.box(0, -0.4, 0, 0.09, 0.4 + 0.72 * f.lift, 0.12, GALVANISED, SURFACE.metal);
  });
}

/** From its kerb to where it ends in the grass, metres beyond the asphalt and above it. */
const PAVING = [[0.08, -0.2], [0.08, 0.11], [0.26, 0.12], [1.75, 0.14], [1.95, -0.75]] as const;

function addPavement(shapes: ShapeBuilder, { route, ground, stone }: Site, pavement: Stretch, from: number, to: number): void {
  const part = { ...pavement, from: Math.max(pavement.from, from), to: Math.min(pavement.to, to) };
  if (part.to - part.from < 0.5) return;
  const frames = framesAlong(route, part, ground.biome.road.halfWidth, 2, (spot) => spot.y);
  // It comes up out of the ground at both ends.
  for (const f of frames) f.y -= 0.25 * Math.max(1 - Math.min(f.at - pavement.from, pavement.to - f.at) / 2, 0);
  shapes.sweep(frames, PAVING.slice(0, 3), CONCRETE, SURFACE.stone);
  shapes.sweep(frames, PAVING.slice(2), stone.wall, SURFACE.masonry);
}

function addFence(shapes: ShapeBuilder, { route, ground }: Site, fence: Stretch): void {
  const frames = framesAlong(route, fence, CLEAR.fence, 2.6, (spot) => ground.height(spot.x, spot.z));
  const a = new Vector3();
  const b = new Vector3();
  frames.forEach((f, i) => {
    const lean = (hash2(Math.round(f.x * 8), Math.round(f.z * 8), 5) - 0.5) * 0.05;
    const tint = OLD_WOOD.clone().multiplyScalar(0.85 + 0.3 * hash2(i, Math.round(f.at), 6));
    shapes.stand(f.x + lean, f.y, f.z, f.heading + lean * 4);
    shapes.box(0, -0.4, 0, 0.11, 1.52, 0.11, tint, SURFACE.wood);
    const next = frames[i + 1];
    if (!next) return;
    for (const h of [0.52, 0.94]) {
      a.set(f.x - f.outX * 0.075, f.y + h, f.z - f.outZ * 0.075);
      b.set(next.x - next.outX * 0.075, next.y + h, next.z - next.outZ * 0.075);
      shapes.bar(a, b, 0.045, 0.12, tint, SURFACE.wood);
    }
  });
}

const WALL = [
  [-0.34, -0.3], [-0.29, 0.35], [-0.24, 0.78], [-0.1, 0.92], [0.12, 0.9], [0.24, 0.76], [0.3, 0.3], [0.34, -0.3],
] as const;

function addWall(shapes: ShapeBuilder, { route, ground, stone }: Site, wall: Stretch): void {
  const frames = framesAlong(route, wall, CLEAR.fence, 0.9, (spot) => ground.height(spot.x, spot.z));
  shapes.sweep(frames, WALL, stone.wall, SURFACE.stone, 0.045);
}

/** Old kerb stones: dressed blocks, one every few metres, not all of them upright any more. */
function addKerbStones(shapes: ShapeBuilder, { route, clear, stone, footing }: Site, rail: Stretch, from: number, to: number): void {
  const count = Math.floor((rail.to - rail.from) / 2.7);
  const sample = emptySample();
  for (let i = 0; i <= count; i++) {
    const at = rail.from + i * 2.7;
    const dice = (salt: number) => hash2(Math.round(at * 10), rail.side, 510 + salt);
    if (at < from || at >= to || dice(0) < 0.04) continue;
    route.sample(at, sample);
    const across = rail.side * (clear.rail - 0.1);
    const x = sample.east + Math.cos(sample.heading) * across;
    const z = -sample.north + Math.sin(sample.heading) * across;
    const spot = { x, z, y: sample.elevation, heading: sample.heading, at };
    shapes.stand(x, footing(spot, clear.rail), z, sample.heading + (dice(1) - 0.5) * 0.12);
    const tint = stone.wall.clone().multiplyScalar(0.92 + 0.3 * dice(2));
    // Wider at the foot, the top a little rounded off.
    const [a, b, h] = [0.19, 0.72 + 0.12 * dice(3), 0.5 + 0.08 * dice(4)];
    const lean = (dice(5) - 0.5) * 0.08;
    const ring = (w: number, d: number, y: number, s: number) =>
      [[-w + s, y, d], [w + s, y, d], [w + s, y, -d], [-w + s, y, -d]] as const;
    const rings = [ring(a, b, -0.3, 0), ring(a * 0.88, b * 0.95, h - 0.07, lean), ring(a * 0.6, b * 0.85, h, lean)];
    for (let k = 0; k < 2; k++) {
      for (let c = 0; c < 4; c++) {
        const d = (c + 1) % 4;
        shapes.face([rings[k]![c]!, rings[k]![d]!, rings[k + 1]![d]!, rings[k + 1]![c]!], tint, SURFACE.stone);
      }
    }
    shapes.face(rings[2]!, tint, SURFACE.stone);
  }
}

/** Two squared larch beams on posts. */
function addTimberRail(shapes: ShapeBuilder, { route, clear, footing }: Site, rail: Stretch, from: number, to: number): void {
  const part = { ...rail, from: Math.max(rail.from, from), to: Math.min(rail.to, to) };
  if (part.to - part.from < 1) return;
  const frames = framesAlong(route, part, clear.rail, 2.4, (spot) => footing(spot, clear.rail));
  const a = new Vector3();
  const b = new Vector3();
  frames.forEach((f, i) => {
    const tint = LARCH_WOOD.clone().multiplyScalar(0.82 + 0.3 * hash2(i, Math.round(f.at), 8));
    shapes.stand(f.x + f.outX * 0.13, f.y, f.z + f.outZ * 0.13, f.heading);
    shapes.box(0, -0.4, 0, 0.17, 1.28, 0.17, tint, SURFACE.wood);
    const next = frames[i + 1];
    if (!next) return;
    for (const h of [0.4, 0.74]) {
      shapes.bar(a.set(f.x, f.y + h, f.z), b.set(next.x, next.y + h, next.z), 0.1, 0.17, tint, SURFACE.wood);
    }
  });
}

/** Masonry leaning against the slope, a coping on top, and the ground filled up behind it. */
const RETAINING = [
  [-0.12, -0.4], [0.06, 0.9], [-0.02, 0.9], [-0.02, 1], [0.5, 1], [0.6, 0.95], [2.6, 0.9],
] as const;

function addRetainingWall(shapes: ShapeBuilder, { route, ground, clear, stone }: Site, wall: Stretch): void {
  const frames = framesAlong(route, wall, clear.wall, 1.2, (spot) => spot.y - ROAD_CLEARANCE);
  for (const f of frames) {
    const rise = ground.height(f.x + f.outX * 2.4, f.z + f.outZ * 2.4) - f.y;
    // Tapers into the ground where the slope behind it ends.
    f.lift = Math.min(Math.max(rise * 0.95, 0.15), 2.7);
  }
  // Built in courses, so its top runs evenly although the land does not.
  const lifts = frames.map((f) => f.lift);
  frames.forEach((f, i) => {
    let sum = 0;
    for (let k = -3; k <= 3; k++) sum += lifts[Math.min(Math.max(i + k, 0), lifts.length - 1)]!;
    f.lift = sum / 7;
  });
  shapes.sweep(frames, RETAINING, stone.wall, SURFACE.masonry, 0.03);
}

const BARRIERS = { steel: addRail, 'kerb stones': addKerbStones, timber: addTimberRail } as const;

interface Model {
  points: Vector3[];
  normals: Vector3[];
  index: number[];
}

function toModel(geometry: BufferGeometry, move: (p: Vector3) => void): Model {
  // Weld by position, so that moved corners stay together and shade smoothly.
  const position = geometry.getAttribute('position');
  const points: Vector3[] = [];
  const seen = new Map<string, number>();
  const index: number[] = [];
  const source = geometry.getIndex();
  const total = source ? source.count : position.count;
  for (let i = 0; i < total; i++) {
    const p = new Vector3().fromBufferAttribute(position, source ? source.getX(i) : i);
    const id = `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
    let at = seen.get(id);
    if (at === undefined) {
      at = points.length;
      seen.set(id, at);
      move(p);
      points.push(p);
    }
    index.push(at);
  }
  geometry.dispose();
  const normals = points.map(() => new Vector3());
  const n = new Vector3();
  const e = new Vector3();
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i]!, index[i + 1]!, index[i + 2]!];
    n.subVectors(points[b]!, points[a]!).cross(e.subVectors(points[c]!, points[a]!));
    for (const v of [a, b, c]) normals[v]!.add(n);
  }
  for (const normal of normals) normal.normalize();
  return { points, normals, index };
}

function createRock(shape: number): Model {
  return toModel(new IcosahedronGeometry(1, 2), (p) => {
    const lumps = noise2(p.x * 1.3 + shape * 9, p.z * 1.3 + p.y * 2.1) * 0.3;
    const chips = noise2(p.x * 3.4 - p.y * 2.7, p.z * 3.4 + shape * 5) * 0.12;
    p.multiplyScalar(1 + lumps + chips);
    // Broken along flat faces.
    p.y = Math.min(p.y * 0.72, 0.52 + 0.1 * shape);
    p.x *= 1.15;
  });
}

/** What termites build from the ground they live in: a lumpy cone, steeper towards its top. */
function createMound(): Model {
  return toModel(new IcosahedronGeometry(1, 3), (p) => {
    const lumps = 1 + 0.22 * noise2(p.x * 2.2 + 3, p.z * 2.2 + p.y * 1.4) + 0.1 * noise2(p.x * 5, p.z * 5 - p.y * 4);
    const up = Math.max(p.y, 0);
    const slim = (1 - 0.62 * up ** 0.8) * 0.62 * lumps;
    p.set(p.x * slim, p.y < 0 ? p.y * 0.25 : p.y * 1.55 * (0.93 + 0.07 * lumps), p.z * slim);
  });
}

function createBale(): Model {
  // Round bales, 1.2 m wide and 1.4 m high, lying on their side.
  const points: Vector3[] = [];
  const normals: Vector3[] = [];
  const index: number[] = [];
  const sides = 18;
  for (const end of [-1, 1]) {
    const middle = points.length;
    points.push(new Vector3(0.6 * end, 0.66, 0));
    normals.push(new Vector3(end, 0, 0));
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      points.push(new Vector3(0.6 * end, 0.66 + Math.sin(a) * 0.7, Math.cos(a) * 0.7));
      normals.push(new Vector3(end, 0, 0));
      if (k > 0) index.push(middle, middle + k + (end > 0 ? 1 : 0), middle + k + (end > 0 ? 0 : 1));
    }
  }
  const first = points.length;
  for (let k = 0; k <= sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    for (const end of [-1, 1]) {
      points.push(new Vector3(0.6 * end, 0.66 + Math.sin(a) * 0.7, Math.cos(a) * 0.7));
      normals.push(new Vector3(0, Math.sin(a), Math.cos(a)));
    }
    if (k > 0) {
      const v = first + (k - 1) * 2;
      index.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
  }
  return { points, normals, index };
}

// --- Signs ----------------------------------------------------------------------

/** Width, height and height of the middle above the ground, metres. */
const SIGN_SIZES: Record<Sign['kind'], readonly [number, number, number]> = {
  distance: [0.95, 0.5, 1.9],
  climb: [1, 0.9, 2.05],
  descent: [1, 0.9, 2.05],
  hairpin: [0.62, 0.62, 1.65],
  summit: [2, 0.95, 1.95],
  kangaroo: [1.25, 1.25, 2.1],
  floodway: [1.5, 0.5, 1.75],
};

function createSignFace(
  sign: Sign,
  origin: Vector3,
  { clear, footing, warnings }: Site,
): Mesh<BufferGeometry, MeshStandardNodeMaterial> {
  const diamond = sign.kind === 'kangaroo' || (warnings === 'diamond' && (sign.kind === 'climb' || sign.kind === 'descent'));
  const [w, h, middle] = SIGN_SIZES[diamond ? 'kangaroo' : sign.kind];
  const map = new CanvasTexture(diamond ? drawDiamond(sign) : drawSign(sign, w, h));
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  const material = new MeshStandardNodeMaterial({ map, roughness: 0.55, alphaTest: 0.5, side: DoubleSide });
  const mesh = new Mesh(new PlaneGeometry(w, h), material);
  mesh.position.set(
    sign.x - origin.x,
    footing(sign, clear.sign) + middle - origin.y,
    sign.z - origin.z,
  );
  mesh.rotation.y = -sign.heading;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function drawSign({ kind, text }: Sign, w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = Math.round((256 * h) / w);
  const c = canvas.getContext('2d')!;
  const { width, height } = canvas;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  if (kind === 'hairpin' || kind === 'summit') {
    const [name, elevation] = text.split('|') as [string, string];
    c.fillStyle = '#5a3a26';
    c.fillRect(0, 0, width, height);
    c.strokeStyle = c.fillStyle = '#f1ede2';
    c.lineWidth = 6;
    c.strokeRect(9, 9, width - 18, height - 18);
    const [large, small] = kind === 'hairpin' ? [120, 46] : [46, 36];
    c.font = `600 ${large}px "Helvetica Neue", Arial, sans-serif`;
    c.fillText(name, width / 2, height * 0.42, width - 36);
    c.font = `500 ${small}px "Helvetica Neue", Arial, sans-serif`;
    c.fillText(elevation, width / 2, height * 0.76, width - 36);
    return canvas;
  }
  if (kind === 'floodway') {
    c.fillStyle = YELLOW;
    c.fillRect(0, 0, width, height);
    c.strokeStyle = c.fillStyle = '#17181a';
    c.lineWidth = 4;
    c.strokeRect(6, 6, width - 12, height - 12);
    c.font = '700 40px "Helvetica Neue", Arial, sans-serif';
    c.fillText(text, width / 2, height / 2 + 3, width - 34);
    return canvas;
  }
  if (kind === 'distance') {
    c.fillStyle = '#1d5b3a';
    c.fillRect(0, 0, width, height);
    c.strokeStyle = c.fillStyle = '#f2f1ea';
    c.lineWidth = 7;
    c.strokeRect(10, 10, width - 20, height - 20);
    c.font = '600 74px "Helvetica Neue", Arial, sans-serif';
    c.fillText(text, width / 2, height / 2 + 4, width - 44);
    return canvas;
  }
  // A warning triangle with the gradient and a wedge going up or down.
  c.beginPath();
  c.moveTo(width / 2, 22);
  c.lineTo(width - 20, height - 22);
  c.lineTo(20, height - 22);
  c.closePath();
  c.fillStyle = '#f4f2ea';
  c.fill();
  c.strokeStyle = '#b3261c';
  c.lineWidth = 26;
  c.stroke();
  c.fillStyle = '#17181a';
  c.font = '700 50px "Helvetica Neue", Arial, sans-serif';
  c.fillText(text.replace(' ', ''), width / 2, height * 0.56);
  c.beginPath();
  const [low, high] = kind === 'climb' ? [82, width - 82] : [width - 82, 82];
  c.moveTo(low, height - 46);
  c.lineTo(high, height - 46);
  c.lineTo(high, height - 76);
  c.closePath();
  c.fill();
  return canvas;
}

const YELLOW = '#fcd012';

/** Yellow and on its point: an animal, or the slope ahead. */
function drawDiamond({ kind, text }: Sign): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const size = (canvas.width = canvas.height = 256);
  const c = canvas.getContext('2d')!;
  const outline = (inset: number) => {
    c.beginPath();
    c.moveTo(size / 2, inset);
    c.lineTo(size - inset, size / 2);
    c.lineTo(size / 2, size - inset);
    c.lineTo(inset, size / 2);
    c.closePath();
  };
  c.lineJoin = 'round';
  c.fillStyle = c.strokeStyle = YELLOW;
  c.lineWidth = 12;
  outline(8);
  c.fill();
  c.stroke();
  c.fillStyle = c.strokeStyle = '#17181a';
  c.lineWidth = 5;
  outline(15);
  c.stroke();
  if (kind === 'kangaroo') {
    fillKangaroo(c, size);
    return canvas;
  }
  c.textAlign = 'center';
  c.font = '700 44px "Helvetica Neue", Arial, sans-serif';
  c.fillText(text.replace(' ', ''), size / 2, 108);
  const [low, high] = kind === 'climb' ? [70, size - 70] : [size - 70, 70];
  c.beginPath();
  c.moveTo(low, 172);
  c.lineTo(high, 172);
  c.lineTo(high, 130);
  c.closePath();
  c.fill();
  return canvas;
}

// --- Material ---------------------------------------------------------------------

/** One material for everything, so that a stretch of roadside is one draw call. */
function createRoadsideMaterial(textures: WorldTextures): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ side: DoubleSide });
  const kind = varying(attribute<'float'>('surface', 'float')) as unknown as Node<'float'>;
  const tint = varying(attribute<'vec3'>('tint', 'vec3')) as unknown as Node<'vec3'>;
  const is = (surface: number) => kind.sub(surface).abs().lessThan(0.5).toFloat();
  const distance = length(positionWorld.sub(cameraPosition));
  const p = uv();

  const rock = texture(textures.rock, p.div(1.9));
  const wood = texture(textures.bark, vec2(p.y, p.x).div(vec2(0.55, 1.7)));
  const stain = texture(textures.noise, p.div(6)).b;
  const masonry = is(SURFACE.masonry);
  const stone = is(SURFACE.stone).add(masonry);
  const boards = is(SURFACE.wood);
  const plaster = is(SURFACE.plaster);
  const tiles = is(SURFACE.tiles);
  const metal = is(SURFACE.metal);
  const glass = is(SURFACE.glass);
  const straw = is(SURFACE.straw);
  const gravel = is(SURFACE.gravel);

  material.colorNode = Fn(() => {
    const factor = float(1).toVar();
    factor.mulAssign(mix(float(1), rock.b.mul(1.5).add(0.25), stone));
    factor.mulAssign(mix(float(1), wood.b.mul(1.1).add(0.5), boards));
    factor.mulAssign(mix(float(1), wood.r.mul(0.5).add(wood.b).add(0.25), straw));
    factor.mulAssign(mix(float(1), stain.mul(0.3).add(0.84), plaster.add(metal.mul(0.8))));
    factor.mulAssign(mix(float(1), texture(textures.gravel, p.div(2.2)).b.mul(1.1).add(0.35).mul(stain.mul(0.5).add(0.75)), gravel));
    // Squared blocks in courses of 28 cm, no two of one shade, with open joints.
    const course = p.y.div(0.28);
    const line = course.floor();
    const block = p.x.div(0.52).add(line.mul(0.37)).add(sin(line.mul(5.1)).mul(0.2));
    const seam = max(
      smoothstep(0.43, 0.5, course.fract().sub(0.5).abs()),
      smoothstep(0.46, 0.5, block.fract().sub(0.5).abs()),
    );
    const own = sin(block.floor().mul(12.99).add(line.mul(78.23))).mul(43758.5).fract();
    const laid = own.mul(0.36).add(0.8).mul(seam.mul(0.55).oneMinus());
    factor.mulAssign(mix(float(1), mix(float(0.92), laid, smoothstep(25, 90, distance).oneMinus()), masonry));
    // Rows of roof tiles, 30 cm deep; from afar only their average remains.
    const fine = smoothstep(40, 130, distance).oneMinus();
    const row = p.y.div(0.3);
    const lip = row.fract().mul(0.5).add(0.6);
    const curve = sin(p.x.mul((2 * Math.PI) / 0.24)).mul(0.13).add(1);
    const tile = mix(float(0.86), lip.mul(curve), fine).mul(stain.mul(0.5).add(0.75));
    factor.mulAssign(mix(float(1), tile, tiles));
    return tint.mul(factor);
  })() as unknown as Node<'vec3'>;
  const slope = rock.xy.mul(2).sub(1).mul(stone).add(wood.xy.mul(2).sub(1).mul(boards.mul(0.6).add(straw)));
  material.normalNode = toView(
    normalize(normalWorldGeometry.add(vec3(slope.x, slope.y, slope.x.negate()).mul(0.45))) as unknown as Node<'vec3'>,
  );
  material.metalnessNode = metal.mul(0.55);
  material.roughnessNode = float(0.92)
    .sub(metal.mul(0.42))
    .sub(glass.mul(0.8))
    .sub(is(SURFACE.paint).mul(0.4));
  return material;
}
