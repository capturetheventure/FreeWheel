import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Vector3,
  type Material,
  type Node,
} from 'three/webgpu';
import {
  Fn,
  abs,
  attribute,
  cameraWorldMatrix,
  color,
  cos,
  cross,
  dot,
  float,
  fract,
  length,
  max,
  mix,
  mod,
  normalize,
  positionGeometry,
  screenSize,
  sin,
  smoothstep,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import type { Ground } from '../ground';
import type { Sunlight } from '../look/air';
import type { Look } from '../look/looks';
import { toView } from '../materials';
import { randomStream } from '../noise';
import type { PlantedTree } from '../plants/placement';
import type { PlantUniforms } from '../plants/plantMaterials';
import { leafSpots, meadowSpots, type Spot, type Spots } from './spots';

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;

const MOTES = 700;
/** The air holding motes, metres: a box around the rider that wraps at its sides. */
const AIR = new Vector3(34, 8, 34);
/** Its centre is this far ahead of the camera. */
const AHEAD = 15;
/** Of something 1 m away, per pixel of picture height, at the camera's usual 50 degrees. */
const PIXELS_PER_METRE = 1.07;
const LEAVES_PER_SPOT = 2;
const GNATS_PER_SPOT = 12;
const MOST_SPOTS = 200;
/**
 * Before the darker sky of a sunset, dust, gnats and lit leaves look like stars. They show
 * only where land is behind them: this far below the horizon at least, and in
 * full from the second number on, as the sine of the angle.
 */
const BELOW_SKY = [0.01, 0.07] as const;
/** The most light of a speck at sunset, as it reaches the film. More would burn its colour out to white. */
const MOST_LIGHT = 0.7;
/** What the wind carries drifts this fast, m/s. */
const WIND = { x: 0.55, z: 0.32 };

/**
 * Small life in the air: dust and pollen that light up in the sun, leaves
 * coming down under trees, gnats and butterflies over grass. All motion is a
 * function of time and place worked out on the GPU. Nothing is simulated, and
 * nothing flies between the camera and the rider.
 */
export function createParticles(
  ground: Ground,
  avenues: readonly PlantedTree[],
  sun: Sunlight,
  uniforms: PlantUniforms,
  { air, exposure, sunset }: Pick<Look, 'air' | 'exposure' | 'sunset'>,
) {
  const object = new Group();
  object.name = 'particles';
  const rider = uniform(new Vector3());
  const centre = uniform(new Vector3());
  const time = uniforms.time as unknown as Float;
  const toSun = uniforms.toSun as unknown as Vec3;
  const viewer = uniforms.viewer as unknown as Vec3;
  const sunlight = uniform(new Color(sun.color.r, sun.color.g, sun.color.b).multiplyScalar(sun.strength * (air.dust ?? 1)));

  /** 0 close to the camera and around the line from there to the rider, 1 elsewhere. */
  const outOfTheWay = (at: Vec3): Float => {
    const line = rider.sub(viewer).toVar();
    const offset = at.sub(viewer).toVar();
    const along = dot(offset, line).div(dot(line, line)).clamp(0, 1.25);
    const aside = length(offset.sub(line.mul(along)));
    return smoothstep(0.7, 1.5, aside).mul(smoothstep(1.2, 2.6, length(offset))) as unknown as Float;
  };

  /** 1 where land is sure to be behind something, 0 before the sky; 1 everywhere unless the sun is setting. */
  const beforeLand = (at: Vec3): Float =>
    (sunset
      ? smoothstep(...BELOW_SKY, normalize(at.sub(viewer)).y.negate())
      : float(1)) as unknown as Float;

  /**
   * A round speck facing the camera, never smaller than about a pixel: what
   * is further away gets fainter instead, or it would flicker.
   */
  const speckMaterial = (at: Vec3, radius: Float, strength: Float): MeshBasicNodeMaterial => {
    const material = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
    });
    const place = at.toVar();
    const distance = length(place.sub(viewer)).toVar();
    const pixel = distance.div(screenSize.y.mul(PIXELS_PER_METRE));
    const drawn = max(radius, pixel.mul(1.1)).toVar();
    const shown = strength.mul(outOfTheWay(place)).mul(beforeLand(place)).toVar();
    const corner = positionGeometry.xy.mul(drawn.mul(shown.greaterThan(0.001).toFloat()));
    material.positionNode = place.add(cameraWorldMatrix.mul(vec4(corner, 0, 0)).xyz);

    // Specks of dust throw light forwards: they gleam when the sun is ahead.
    const cosine = dot(normalize(place.sub(viewer)), toSun);
    const gleam = float(0.05).add(float(0.16).div(float(1.5).sub(cosine).pow(2)));
    const share = radius.div(drawn);
    const light = varying(shown.mul(gleam).mul(share.mul(share)));
    const from = varying(place);
    const round = smoothstep(0.1, 1, length(varying(positionGeometry.xy))).oneMinus();
    // Worked out when first drawn: only then are there shadow maps to look into.
    material.colorNode = Fn(() => {
      const lit = sunlight.mul(sun.reaching(from as unknown as Vec3)).mul(light);
      if (!sunset) return vec4(lit.mul(round), 1);
      const brightest = max(lit.r, max(lit.g, lit.b));
      return vec4(lit.div(brightest.mul(exposure / MOST_LIGHT).add(1)).mul(round), 1);
    })();
    return material;
  };

  // --- Dust and pollen --------------------------------------------------------
  const random = randomStream(41);
  const motes = instances(createQuad(), MOTES, () => [random(), random(), random(), random()]);
  const seed = attribute<'vec4'>('spot', 'vec4');
  const moteAt = () => {
    const wobble = vec3(
      sin(time.mul(0.5).add(seed.w.mul(40))),
      sin(time.mul(0.37).add(seed.x.mul(50))),
      cos(time.mul(0.43).add(seed.y.mul(45))),
    ).mul(0.35);
    const drift = vec3(WIND.x, -0.025, WIND.z).mul(time).mul(seed.w.mul(0.6).add(0.6));
    const air = vec3(AIR.x, AIR.y, AIR.z);
    const low = centre.sub(air.mul(0.5));
    return mod(seed.xyz.mul(air).add(drift).add(wobble).sub(low), air).add(low) as unknown as Vec3;
  };
  const inAir = moteAt();
  // Faded out where the box wraps round, so nothing appears or vanishes there.
  const border = abs(inAir.sub(centre)).div(vec3(AIR.x / 2, AIR.y / 2, AIR.z / 2));
  const inside = smoothstep(0.75, 1, max(border.x, max(border.y, border.z))).oneMinus();
  // Most are fine dust; a few are fluff from seeds.
  const fluff = smoothstep(0.93, 0.96, seed.w);
  const moteMaterial = speckMaterial(
    inAir,
    mix(0.0055, 0.013, fluff) as unknown as Float,
    inside.mul(mix(15, 7, fluff)).mul(ground.biome.atmosphere.pollen ?? 1) as unknown as Float,
  );
  const dust = add(motes.geometry, moteMaterial, MOTES);

  // --- Gnats: loose balls of them dancing over the grass ------------------------
  const gnats = instances(createQuad(), MOST_SPOTS * GNATS_PER_SPOT);
  const which = attribute<'float'>('which', 'float');
  const dance = (rate: number, salt: number): Float =>
    sin(time.mul(which.mul(17.3).add(salt).fract().mul(rate).add(rate)).add(which.mul(29 * salt))) as unknown as Float;
  const swarm = vec3(
    dance(1.6, 1.3).mul(0.42).add(dance(4.2, 2.1).mul(0.12)),
    dance(2.3, 3.7).mul(0.38).add(seed.w.mul(0.9)).add(1.35),
    dance(1.9, 5.1).mul(0.42).add(dance(3.8, 6.3).mul(0.12)),
  );
  const near = smoothstep(26, 36, length(seed.xz.sub(viewer.xz))).oneMinus();
  const gnatMaterial = speckMaterial(
    seed.xyz.add(swarm) as unknown as Vec3,
    float(0.004) as unknown as Float,
    // Not every meadow spot has a swarm.
    near.mul(smoothstep(0.55, 0.56, seed.w)).mul(16) as unknown as Float,
  );
  const swarms = add(gnats.geometry, gnatMaterial, 0);

  // --- Falling leaves -----------------------------------------------------------
  const leaves = instances(createLeaf(), MOST_SPOTS * LEAVES_PER_SPOT);
  const own = fract(seed.w.mul(13.7).add(which.mul(0.618)));
  const fall = time.div(own.mul(5).add(8)).add(own.mul(7));
  const down = fract(fall).toVar();
  const swing = time.mul(own.mul(0.8).add(1.6)).add(own.mul(40)).toVar();
  const from = own.mul(2.6).add(5.4);
  const leafAt = seed.xyz.add(
    vec3(
      sin(swing).mul(0.45).add(down.sub(0.5).mul(WIND.x * 9)).add(sin(own.mul(90)).mul(2)),
      from.mul(down.oneMinus()).add(cos(swing.mul(2)).mul(0.09)),
      cos(swing.mul(0.8)).mul(0.4).add(down.sub(0.5).mul(WIND.z * 9)).add(cos(own.mul(70)).mul(2)),
    ),
  );
  const leafGrown = smoothstep(0, 0.07, down)
    .mul(smoothstep(0.93, 1, down).oneMinus())
    .mul(smoothstep(28, 36, length(leafAt.xz.sub(viewer.xz))).oneMinus());
  // Rocking like a boat while slowly turning round.
  const tilt = sin(swing).mul(0.9);
  const spin = swing.mul(0.55);
  const leafMaterial = flutterMaterial(leafAt as unknown as Vec3, leafGrown as unknown as Float, tilt as unknown as Float, spin as unknown as Float, 0.075, positionGeometry as unknown as Vec3);
  leafMaterial.colorNode = varying(
    mix(color(0x7d7a2c), color(0xa8762a), smoothstep(0.3, 0.9, fract(own.mul(5)))),
  ) as unknown as Vec3;
  const falling = add(leaves.geometry, leafMaterial, 0);

  // --- Butterflies ----------------------------------------------------------------
  const butterflies = instances(createWings(), MOST_SPOTS);
  const trip = time.mul(0.35).add(seed.w.mul(60)).toVar();
  const flightAt = seed.xyz.add(
    vec3(
      sin(trip).mul(2.3).add(sin(trip.mul(2.7)).mul(0.5)),
      sin(trip.mul(3.1)).mul(0.28).add(sin(time.mul(5).add(seed.w.mul(9))).mul(0.05)).add(0.95),
      cos(trip.mul(0.9)).mul(2.1).add(cos(trip.mul(2.3)).mul(0.5)),
    ),
  );
  const flap = sin(time.mul(21).add(seed.w.mul(33))).mul(0.62).add(0.45);
  const g = positionGeometry;
  const wings = vec3(g.x.mul(cos(flap)), abs(g.x).mul(sin(flap)), g.z) as unknown as Vec3;
  const some = smoothstep(0.44, 0.45, seed.w).oneMinus();
  const flying = smoothstep(26, 34, length(flightAt.xz.sub(viewer.xz))).oneMinus().mul(some);
  const wingMaterial = flutterMaterial(flightAt as unknown as Vec3, flying as unknown as Float, float(0) as unknown as Float, trip.mul(1.6) as unknown as Float, 0.042, wings);
  wingMaterial.colorNode = varying(
    fract(seed.w.mul(37)).greaterThan(0.6).select(color(0x6f8fc9), fract(seed.w.mul(37)).greaterThan(0.3).select(color(0xe8d64e), color(0xefeee4))),
  ) as unknown as Vec3;
  const flights = add(butterflies.geometry, wingMaterial, 0);

  function flutterMaterial(at: Vec3, grown: Float, tilt: Float, spin: Float, size: number, shape: Vec3) {
    const material = new MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0, side: DoubleSide });
    const right = vec3(cos(spin), 0, sin(spin));
    const up = normalize(vec3(sin(spin).negate().mul(sin(tilt)), cos(tilt), cos(spin).mul(sin(tilt))));
    const ahead = cross(right, up);
    const local = right.mul(shape.x).add(up.mul(shape.y)).add(ahead.mul(shape.z));
    material.positionNode = at.add(local.mul(size).mul(grown).mul(outOfTheWay(at)).mul(beforeLand(at)));
    material.normalNode = toView(varying(normalize(up.add(toSun.mul(0.5)))) as unknown as Vec3);
    return material;
  }

  function add(geometry: InstancedBufferGeometry, material: Material, count: number): Mesh<InstancedBufferGeometry> {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.visible = false;
    // At least one, so that all shaders are compiled at the start.
    geometry.instanceCount = Math.max(1, count);
    object.add(mesh);
    return mesh;
  }

  const underTrees = leafSpots(ground, avenues);
  const overGrass = meadowSpots(ground);
  let share = 1;
  let counts = { leaves: 0, gnats: 0, butterflies: 0 };
  const ahead = new Vector3();

  function refill(spots: Spots, position: Vector3, lists: { attribute: InstancedBufferAttribute; copies: number }[]): number | null {
    const found = spots.around(position);
    if (!found) return null;
    found.length = Math.min(found.length, MOST_SPOTS);
    for (const { attribute, copies } of lists) writeSpots(attribute, found, copies);
    return found.length;
  }

  return {
    object,
    /** `portion` is the share of all particles to draw, 0 to 1. */
    update(riderPosition: Vector3, camera: Vector3, portion: number): void {
      rider.value.copy(riderPosition).y += 0.9;
      ahead.subVectors(riderPosition, camera).setY(0).normalize();
      centre.value.copy(camera).addScaledVector(ahead, AHEAD);

      const under = refill(underTrees, riderPosition, [{ attribute: leaves.spot, copies: LEAVES_PER_SPOT }]);
      const over = refill(overGrass, riderPosition, [
        { attribute: gnats.spot, copies: GNATS_PER_SPOT },
        { attribute: butterflies.spot, copies: 1 },
      ]);
      if (under !== null) counts = { ...counts, leaves: under * LEAVES_PER_SPOT };
      if (over !== null) counts = { ...counts, gnats: over * GNATS_PER_SPOT, butterflies: over };
      share = portion;

      const visible = sun.ready();
      for (const [mesh, count] of [
        [dust, MOTES],
        [falling, counts.leaves],
        [swarms, counts.gnats],
        [flights, counts.butterflies],
      ] as const) {
        mesh.visible = visible;
        mesh.geometry.instanceCount = Math.max(1, Math.ceil(count * share));
      }
    },
    dispose(): void {
      for (const mesh of object.children as Mesh<InstancedBufferGeometry, Material>[]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    },
  };
}

/** `spot`: random numbers, or a place and one random number. `which`: tells copies at one spot apart. */
function instances(shape: BufferGeometry, count: number, fill?: () => number[]) {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(shape.getIndex());
  geometry.setAttribute('position', shape.getAttribute('position'));
  const data = new Float32Array(count * 4);
  if (fill) for (let i = 0; i < count; i++) data.set(fill(), i * 4);
  const spot = new InstancedBufferAttribute(data, 4);
  spot.setUsage(DynamicDrawUsage);
  geometry.setAttribute('spot', spot);
  const which = Float32Array.from({ length: count }, (_, i) => (i * 0.61803) % 1);
  geometry.setAttribute('which', new InstancedBufferAttribute(which, 1));
  return { geometry, spot };
}

function writeSpots(attribute: InstancedBufferAttribute, spots: Spot[], copies: number): void {
  const data = attribute.array as Float32Array;
  let at = 0;
  // All first copies, then all second ones: drawing fewer thins every spot out alike.
  for (let copy = 0; copy < copies; copy++) {
    for (const { x, y, z, seed } of spots) {
      data[at++] = x;
      data[at++] = y;
      data[at++] = z;
      data[at++] = seed;
    }
  }
  attribute.needsUpdate = true;
}

function shape(points: number[], index: number[]): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
  geometry.setIndex(index);
  return geometry;
}

const createQuad = () => shape([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], [0, 1, 2, 2, 1, 3]);

/** Lying flat, 1 long, folded along the rib. */
const createLeaf = () =>
  shape(
    [0, 0, -0.55, -0.3, 0.09, -0.1, 0, 0, 0.55, 0.3, 0.09, -0.1],
    [0, 1, 2, 0, 2, 3],
  );

/** Two wings joined along the body, which points along z. */
const createWings = () =>
  shape(
    [0, 0, 0.35, 0, 0, -0.45, -1, 0, 0.75, -0.72, 0, -0.75, 1, 0, 0.75, 0.72, 0, -0.75],
    [0, 1, 2, 2, 1, 3, 0, 4, 1, 4, 5, 1],
  );
