import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Color,
  DetachedBindMode,
  Group,
  Matrix4,
  Mesh,
  MeshLambertNodeMaterial,
  MeshStandardNodeMaterial,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector3,
} from 'three/webgpu';
import { attribute, float, fwidth, mix, positionGeometry, smoothstep, step, uniform, vec3 } from 'three/tsl';
import { inSlices, slices } from '../../world/slices';
import type { Kit } from '../kit';
import { SharedCache } from '../mesh/shared';
import { indexAttribute, sweep } from '../mesh/builder';
import { footPitch, type BikeFit } from '../rig/bikeFit';
import { GEARS } from '../rig/drivetrain';
import type { RiderMotion } from '../rig/motion';
import { clamp } from '../rig/smooth';
import {
  BIKE_BONES,
  BUILT_ON,
  buildingBike,
  buildSpokeBlur,
  buildSpokes,
  derailleur,
  type BikeBone,
} from './bikeGeometry';

interface BikeParts {
  body: BufferGeometry;
  /** One for each of `GEARS`. */
  chains: BufferGeometry[];
  frontSpokes: BufferGeometry;
  rearSpokes: BufferGeometry;
  blur: BufferGeometry;
}

const shared = new SharedCache<Promise<BikeParts>>((made) => void made.then((parts) => {
  for (const geometry of Object.values(parts).flat()) geometry.dispose();
}));

/** Spokes start to blur at one wheel speed and are gone at the other, rad/s. */
const BLUR_FROM = 7;
const BLUR_TO = 20;
/** Share of the disc that spokes cover, a little more than the truth so it reads. */
const BLUR_OPACITY = 0.09;

const X = new Vector3(1, 0, 0);
const ONE = new Vector3(1, 1, 1);

/** The bike of one rider, in bike space under `group`. */
export async function createBike(fit: BikeFit, fitKey: string, kit: Kit) {
  const { value: made, release } = shared.acquire(fitKey, () => inSlices(createParts(fit), slices()));
  const parts = await made;
  const group = new Group();
  group.name = 'bike';

  // --- Everything solid: one skinned mesh ---
  const tint = attribute<'vec4'>('tint', 'vec4');
  const finish = attribute<'vec3'>('finish', 'vec3');
  // The frame looks dipped: dark up to a slanting line, with a fine line above it.
  const above = positionGeometry.y.sub(fit.crank.y + 0.125).add(positionGeometry.z.mul(0.1));
  const pixel = fwidth(above).clamp(1e-5, 0.02);
  const over = (height: number) => smoothstep(pixel.negate(), pixel, above.sub(height));
  const paints = {
    frame: uniform(new Color(kit.frame)),
    frameAccent: uniform(new Color(kit.frameAccent)),
    tyreWall: uniform(new Color(kit.tyreWall)),
  };
  const frame = paints.frame.rgb;
  const accent = paints.frameAccent;
  const primary = mix(mix(frame.mul(0.1).add(0.004), accent, over(0.008)), frame, over(0.0125));
  const paint = mix(vec3(1), mix(mix(primary, accent, step(1.5, tint.w)), paints.tyreWall, step(2.5, tint.w)), step(0.5, tint.w));
  const material = new MeshStandardNodeMaterial();
  material.name = 'bike';
  material.colorNode = tint.rgb.mul(paint).mul(mix(float(1), finish.z, 0.6));
  material.aoNode = finish.z;
  material.roughnessNode = finish.x;
  material.metalnessNode = finish.y;

  // The bones are not in the scene: their matrices stay in bike space, where
  // numbers are small and exact however far along the route the rider is.
  const rest = restMatrices(fit);
  const bones = BIKE_BONES.map((name) => {
    const bone = new Bone();
    bone.name = name;
    return bone;
  });
  const skeleton = new Skeleton(bones, BIKE_BONES.map((name) => rest[name].clone().invert()));
  const body = new SkinnedMesh(parts.body, material);
  body.bindMode = DetachedBindMode;
  body.bind(skeleton, new Matrix4());
  body.boundingSphere = new Sphere(new Vector3(0, 0.5, 0), 1.1);
  body.castShadow = body.receiveShadow = true;
  group.add(body);
  const matrix = (name: BikeBone) => bones[BIKE_BONES.indexOf(name)]!.matrixWorld;

  // --- Chain: the links run through a still mesh, in the shader ---
  const travel = uniform(0);
  const links = attribute<'float'>('links', 'float');
  const chainMaterial = new MeshStandardNodeMaterial();
  chainMaterial.name = 'chain';
  // Outer and inner plates take turns; each link has a waist.
  const place = links.sub(travel);
  const isOuter = step(0.5, place.mul(0.5).fract());
  const waist = place.fract().sub(0.5).abs().mul(2);
  chainMaterial.colorNode = mix(vec3(0.11), vec3(0.42), isOuter.mul(0.6).add(waist.mul(0.4)));
  chainMaterial.roughnessNode = float(0.38);
  chainMaterial.metalnessNode = float(0.9);
  const chains = parts.chains.map((geometry) => {
    const chain = new Mesh(geometry, chainMaterial);
    chain.castShadow = true;
    group.add(chain);
    return chain;
  });
  const hangs = GEARS.map(({ cog }) => derailleur(fit, cog));
  const built = derailleur(fit, BUILT_ON);

  // --- Spokes: drawn one by one when slow, as a haze when fast ---
  const spokeMaterial = new MeshStandardNodeMaterial({
    color: 0x9a9da3, roughness: 0.35, metalness: 0.9, transparent: true,
  });
  spokeMaterial.name = 'spokes';
  const blurMaterial = new MeshLambertNodeMaterial({
    color: 0x8d9096, transparent: true, depthWrite: false,
  });
  blurMaterial.name = 'spoke blur';
  const wheels = (['frontWheel', 'rearWheel'] as const).map((bone) => {
    const spokes = new Mesh(
      bone === 'frontWheel' ? parts.frontSpokes : parts.rearSpokes,
      spokeMaterial,
    );
    const blur = new Mesh(parts.blur, blurMaterial);
    blur.receiveShadow = true;
    for (const mesh of [spokes, blur]) {
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
    return { bone, spokes, blur };
  });

  const turn = new Quaternion();
  const local = new Matrix4();
  const steer = new Matrix4();
  const toAxis = new Matrix4().makeTranslation(-fit.headTop.x, -fit.headTop.y, -fit.headTop.z);
  /** A part turned forward about its own axle by `angle`. */
  const spin = (bone: BikeBone, axle: Vector3, angle: number) => {
    turn.setFromAxisAngle(X, -angle);
    return matrix(bone).compose(axle, turn, ONE);
  };

  return {
    group,
    wear(next: Kit): void {
      for (const [name, paint] of Object.entries(paints)) paint.value.set(next[name as keyof typeof paints]);
    },
    update(motion: RiderMotion): void {
      turn.setFromAxisAngle(fit.steerAxis, -motion.pose.steer);
      steer.compose(fit.headTop, turn, ONE).multiply(toAxis);
      matrix('steerer').copy(steer);
      spin('frontWheel', fit.frontHub, motion.wheelTurn).premultiply(steer);
      spin('rearWheel', fit.rearHub, motion.wheelTurn);
      spin('cassette', fit.rearHub, motion.cassetteTurn);
      const cranks = spin('cranks', fit.crank, motion.crankTurn);
      for (const side of [1, -1]) {
        // The pedal turns with the shoe, not with the crank.
        const phase = side > 0 ? motion.crankTurn : motion.crankTurn + Math.PI;
        const pitch = footPitch(phase) + 0.157 * motion.pose.standing;
        turn.setFromAxisAngle(X, motion.crankTurn - pitch);
        local.makeRotationFromQuaternion(turn).setPosition(0, side * fit.crankLength, 0);
        matrix(side > 0 ? 'pedalR' : 'pedalL').multiplyMatrices(cranks, local);
      }
      travel.value = motion.chainTravel;

      // The derailleur follows the chain across the sprockets.
      const { index } = motion.gears;
      chains.forEach((chain, i) => (chain.visible = i === index));
      const { guide, tension } = hangs[index]!;
      const dx = guide.x - built.guide.x;
      const dy = guide.y - built.guide.y;
      matrix('cage').makeTranslation(dx, dy, 0);
      spin('guide', guide, -motion.jockeyTurn);
      spin('tension', tension, motion.jockeyTurn);
      // Its arm is bolted on at the top, and only reaches farther below.
      const hub = fit.rearHub.y;
      const reach = built.guide.y - hub;
      matrix('mech').set(
        1, dx / reach, 0, (-dx / reach) * hub,
        0, 1 + dy / reach, 0, (-dy / reach) * hub,
        0, 0, 1, 0,
        0, 0, 0, 1,
      );

      const blurred = clamp((motion.wheelSpeed - BLUR_FROM) / (BLUR_TO - BLUR_FROM), 0, 1);
      spokeMaterial.opacity = 1 - blurred;
      blurMaterial.opacity = blurred * BLUR_OPACITY;
      for (const { bone, spokes, blur } of wheels) {
        spokes.visible = blurred < 1;
        blur.visible = blurred > 0;
        spokes.matrix.copy(matrix(bone));
        blur.matrix.copy(matrix(bone));
        spokes.matrixWorldNeedsUpdate = blur.matrixWorldNeedsUpdate = true;
      }
    },
    dispose(): void {
      group.removeFromParent();
      release();
      skeleton.dispose();
      for (const m of [material, chainMaterial, spokeMaterial, blurMaterial]) m.dispose();
    },
  };
}

export type Bike = Awaited<ReturnType<typeof createBike>>;

/** Where each part is built: steering straight, right crank up. */
function restMatrices(fit: BikeFit): Record<BikeBone, Matrix4> {
  const { guide, tension } = derailleur(fit, BUILT_ON);
  const to = (p: Vector3, dy = 0) => new Matrix4().makeTranslation(p.x, p.y + dy, p.z);
  return {
    frame: new Matrix4(),
    steerer: new Matrix4(),
    frontWheel: to(fit.frontHub),
    rearWheel: to(fit.rearHub),
    cassette: to(fit.rearHub),
    cranks: to(fit.crank),
    pedalR: to(fit.crank, fit.crankLength),
    pedalL: to(fit.crank, -fit.crankLength),
    mech: new Matrix4(),
    cage: new Matrix4(),
    guide: to(guide),
    tension: to(tension),
  };
}

function* createParts(fit: BikeFit): Generator<void, BikeParts> {
  const { geometry, chains } = yield* buildingBike(fit);
  const bands: BufferGeometry[] = [];
  for (const { points, links } of chains) {
    yield;
    bands.push(buildChain(points, links));
  }
  yield;
  const frontSpokes = buildSpokes('front');
  yield;
  const rearSpokes = buildSpokes('rear');
  return { body: geometry, chains: bands, frontSpokes, rearSpokes, blur: buildSpokeBlur() };
}

/** A band along the chain's line, with `links` counting links from its start. */
function buildChain(points: Vector3[], linkCount: number): BufferGeometry {
  // Repeat the first point: the count jumps back to zero there.
  const path = [...points, points[0]!];
  const around = 8;
  const { positions, normals, indices } = sweep(path, () => [0.0032, 0.0042], { around, square: 6 });
  const lengths = [0];
  for (let i = 1; i < path.length; i++) {
    lengths.push(lengths[i - 1]! + path[i]!.distanceTo(path[i - 1]!));
  }
  const total = lengths[path.length - 1]!;
  const links: number[] = [];
  // The sweep's rings: a cap, one ring per point, a cap.
  for (const ring of [0, ...path.keys(), path.length - 1]) {
    for (let k = 0; k < around; k++) links.push((lengths[ring]! / total) * linkCount);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normals), 3));
  geometry.setAttribute('links', new BufferAttribute(new Float32Array(links), 1));
  geometry.setIndex(indexAttribute(indices, positions.length / 3));
  return geometry;
}
