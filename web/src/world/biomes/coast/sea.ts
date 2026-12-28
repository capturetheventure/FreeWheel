import {
  BufferAttribute, BufferGeometry, Color, DataTexture, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Vector3, type Node,
} from 'three/webgpu';
import {
  Fn, attribute, cameraPosition, color, dot, exp, float, floor, fract, fwidth, length, max, mix, modelWorldMatrix, normalize, output, positionGeometry,
  positionWorld, sin, smoothstep, texture, time, uniform, varying, vec2, vec3, vec4,
} from 'three/tsl';
import { toView } from '../../materials';
import { inSkyMap, type SkyLight } from '../../sky';
import type { WorldTextures } from '../../textures';
import type { Atmosphere, Sea } from '../biome';
import { DEEPEST } from './shore';
import { seaFloor, throughWater } from './water';
import { createWaves } from './waves';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** From here on the sea is one colour for each direction, metres... */
const FAR = [3800, 7600] as const;
/** ...drawn on a ring round the camera past the end of the land. */
const RING = [7900, 9000, 10_200] as const;
const AROUND = 96;
const EARTH = 6_371_000;
/** However far the horizon, no more haze than there is over so many metres: its line stays hard. */
const HAZIEST = 15_000;

/**
 * The sea is drawn as the light on its surface, over a bottom that already has the
 * colour of what is seen through water (`water.ts`). So the depth is the true one
 * for every rock, nothing has to be copied from the screen, and where the water
 * ends it has no edge. Where it is deep or far off it hides the bottom altogether.
 */
export function createSea(textures: WorldTextures, level: number, { haze }: Pick<Atmosphere, 'haze'>): Sea {
  const waves = createWaves();
  const nothing = new DataTexture(new Uint8Array([90, 130, 180, 255]), 1, 1);
  nothing.needsUpdate = true;
  const sky = texture(nothing);
  const toSun = uniform(new Vector3(0, 1, 0));
  const sunlight = uniform(new Color(1, 1, 1));
  const skyTo = (direction: Vec3, blur: number | Float) => sky.sample(inSkyMap(direction)).level(typeof blur === 'number' ? float(blur) : blur).rgb as unknown as Vec3;

  /** Light that comes back from water with a slope, towards an eye along `ray`; how much of it is the water's own is in alpha. */
  const mirrored = (ray: Vec3, tilt: Vec2, rough: Float): Node<'vec4'> => {
    const toEye = ray.negate();
    const normal = normalize(vec3(tilt.x.negate(), 1, tilt.y.negate())).toVar();
    // Of all the little slopes, those turned to the eye are seen: a rough sea never becomes a mirror.
    // From afar many waves share a pixel, and each shows another piece of sky.
    const blur = rough.sub(0.085).mul(24).add(3) as unknown as Float;
    const facing = dot(normal, toEye).clamp(0.02, 1).toVar();
    const share = facing.oneMinus().pow(3.7).mul(0.5).add(0.02).toVar();
    const off = toEye.negate().add(normal.mul(facing.mul(2)));
    const light = skyTo(normalize(vec3(off.x, off.y.abs().add(0.13), off.z)) as unknown as Vec3, blur).toVar();
    const half = normalize(toEye.add(toSun));
    const cosine = dot(normal, half).clamp(0.001, 1).toVar();
    const square = cosine.mul(cosine).toVar();
    const spread = rough.mul(rough).toVar();
    const glint = exp(square.oneMinus().div(square).div(spread).negate()).div(spread.mul(square).mul(square).mul(4 * Math.PI));
    const lit = sunlight.mul(glint.mul(share).div(facing.max(0.12)).min(7));
    return vec4(light.mul(share).add(lit), share) as unknown as Node<'vec4'>;
  };

  const hazed = (light: Vec3, ray: Vec3, distance: Float): Vec3 => {
    const kept = exp(vec3(0.7, 0.92, 1.3).mul(distance.min(HAZIEST).mul(-haze)));
    const air = skyTo(normalize(vec3(ray.x, 0.045, ray.z)) as unknown as Vec3, 5);
    return mix(air, light, kept) as unknown as Vec3;
  };

  const beyond = (direction: Vec3): Vec3 =>
    Fn(() => {
      const ray = normalize(direction).toVar();
      const down = ray.y.negate().max(1e-5);
      const distance = cameraPosition.y.sub(level).max(0.5).div(down).toVar();
      const at = cameraPosition.xz.add(ray.xz.mul(distance.min(60_000)));
      // Gusts roughen the water in bands.
      const gusts = texture(textures.noise, at.div(vec2(5200, 2100))).level(float(2)).b.sub(0.5).mul(smoothstep(30_000, 9000, distance));
      const back = mirrored(ray as unknown as Vec3, vec2(0) as unknown as Vec2, float(0.2) as unknown as Float).toVar();
      const own = throughWater(vec3(0) as unknown as Vec3, float(DEEPEST) as unknown as Float)
        .mul(sunlight.mul(toSun.y.max(0)).add(skyTo(vec3(0, 1, 0) as unknown as Vec3, 7).mul(Math.PI)))
        .div(Math.PI)
        .mul(back.w.oneMinus());
      return hazed(own.add(back.rgb).mul(gusts.mul(0.35).add(1)) as unknown as Vec3, ray as unknown as Vec3, distance as unknown as Float);
    })() as unknown as Vec3;

  // --- The surface, on the land's own triangles ---
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0, transparent: true, depthWrite: false });
  material.fog = false;
  /** A slow rise and fall, which runs up the beach and back. */
  const swell = (at: Vec2) => sin(at.x.mul(0.021).add(at.y.mul(0.034)).add(time.mul(0.62))).mul(0.085)
    .add(sin(at.x.mul(0.05).sub(at.y.mul(0.019)).add(time.mul(0.94))).mul(0.05));
  const root = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz as unknown as Vec2;
  material.positionNode = vec3(positionGeometry.x, swell(root).add(level), positionGeometry.z);
  const rocky = attribute<'vec4'>('cover', 'vec4').w;

  const at = positionWorld.xz;
  const deep = varying(float(level).sub(positionGeometry.y)).add(swell(at as unknown as Vec2)).toVar() as unknown as Float;
  const toEye = cameraPosition.sub(positionWorld);
  const distance = length(toEye).toVar() as unknown as Float;
  const ray = toEye.div(distance).negate().toVar() as unknown as Vec3;

  // Three sizes of waves, each going its own way.
  const long = texture(waves, at.div(118).add(time.mul(vec2(-0.011, -0.006))));
  const middle = texture(waves, vec2(at.y, at.x.negate()).div(37).add(time.mul(vec2(-0.02, 0.013))));
  const short = texture(waves, at.div(8.3).add(vec2(at.y, at.x).div(31)).add(time.mul(vec2(0.05, -0.043))));
  const slopes = (map: Node<'vec4'>) => map.xy.mul(2).sub(1);
  // Out of the wind, the water of a bay is calmer.
  const open = smoothstep(1, 16, deep).mul(0.6).add(0.4);
  const tilt = slopes(long).mul(0.1)
    .add(vec2(slopes(middle).y.negate(), slopes(middle).x).mul(0.13))
    .add(slopes(short).mul(0.17))
    .mul(open)
    .toVar() as unknown as Vec2;
  const back = mirrored(ray, tilt, mix(float(0.085), 0.2, smoothstep(30, 2500, distance)) as unknown as Float).toVar();

  // --- Foam ---
  const lace = texture(waves, at.div(9.5).add(tilt.mul(0.3)).add(time.mul(vec2(0.008, 0.005)))).a;
  const fine = texture(waves, vec2(at.y, at.x).div(3.7).sub(time.mul(vec2(0.01, 0.006)))).a;
  const web = lace.mul(0.6).add(fine.mul(0.5)).toVar();
  // How far out over a beach it is so deep, see `offBeach`.
  const out = deep.div(DEEPEST).clamp(1e-5, 0.9).oneMinus().log().negate().pow(0.8).mul(780).toVar();
  const wander = texture(textures.noise, at.div(210)).b.sub(0.5).toVar();
  const phase = out.div(31).add(time.mul(0.085)).add(wander.mul(1.6)).toVar();
  const behind = fract(phase).toVar();
  // No line is unbroken, and none like the next.
  const strength = texture(textures.noise, at.div(330).add(floor(phase).mul(0.37))).level(float(1)).g;
  const breaking = smoothstep(0.44, 0.6, strength.add(smoothstep(60, 20, out).mul(0.12)))
    .mul(smoothstep(62, 96, out).oneMinus())
    .mul(smoothstep(0.02, 0.3, deep));
  const step = fwidth(phase).min(1);
  const front = smoothstep(0, 0.03, behind).mul(smoothstep(0.1, 0.2, behind).oneMinus());
  const trail = smoothstep(0.08, 0.62, behind).oneMinus()
    .mul(smoothstep(0.35, 0.8, web.add(smoothstep(0, 0.5, behind).oneMinus().mul(0.35))));
  const surf = max(front, trail.mul(0.75)).mul(breaking).mul(smoothstep(0.35, 0.8, step).oneMinus()).mul(rocky.oneMinus());
  // The last of a wave, running up the sand.
  const edge = smoothstep(0.02, 0.075, deep).oneMinus().mul(smoothstep(0.1, 0.5, web.add(0.15))).mul(0.75).mul(rocky.oneMinus());
  // Against rock it churns, now more and now less.
  const surge = sin(time.mul(0.8).add(wander.mul(24))).mul(0.35).add(0.75);
  const churn = smoothstep(0.1, surge.mul(2.6).add(1.2), deep).oneMinus()
    .mul(smoothstep(0.3, 0.75, web.add(smoothstep(0, 1.4, deep).oneMinus().mul(0.5))))
    .mul(rocky);
  const caps = smoothstep(0.8, 0.92, long.b.mul(0.55).add(middle.b.mul(0.45)).add(wander.mul(0.16)))
    .mul(smoothstep(0.35, 0.7, web)).mul(smoothstep(12, 26, deep)).mul(0.55);
  // At its very edge the water is a film that shows nothing of its own.
  const film = smoothstep(0, 0.07, deep);
  const foam = max(max(surf, edge), max(churn, caps)).clamp(0, 1).mul(film).toVar();
  const share = back.w.mul(film).toVar();
  // Where no bottom is in sight, or it is too far off to look into.
  const hides = max(smoothstep(8, 17, deep), smoothstep(700, 2400, distance)).toVar();

  const clear = hides.oneMinus().mul(share.oneMinus()).mul(foam.oneMinus());
  const opacity = clear.oneMinus().max(1e-3).toVar();
  const body = throughWater(seaFloor(textures, at as unknown as Vec2, deep, rocky as unknown as Float), deep);
  // Blending multiplies all of it by the opacity again.
  material.colorNode = body.mul(hides).mul(share.oneMinus()).mul(foam.oneMinus()).add(color(0xf4f7f7).mul(foam)).div(opacity);
  material.emissiveNode = back.rgb.mul(film).mul(foam.oneMinus()).div(opacity);
  material.opacityNode = opacity;
  material.normalNode = toView(vec3(0, 1, 0) as unknown as Vec3);
  material.outputNode = Fn(() => {
    const near = hazed(output.rgb as unknown as Vec3, ray, distance);
    return vec4(mix(near, beyond(ray), smoothstep(...FAR, distance)), output.a);
  })();

  // --- Past the end of the land ---
  const ringMaterial = new MeshBasicNodeMaterial();
  ringMaterial.fog = false;
  ringMaterial.colorNode = beyond(positionWorld.sub(cameraPosition) as unknown as Vec3);
  const geometry = new BufferGeometry();
  const points = new BufferAttribute(new Float32Array((AROUND + 1) * RING.length * 3), 3);
  geometry.setAttribute('position', points);
  const index: number[] = [];
  for (let k = 0; k < AROUND; k++) {
    for (let r = 0; r + 1 < RING.length; r++) {
      const a = k * RING.length + r;
      index.push(a, a + RING.length, a + 1, a + 1, a + RING.length, a + RING.length + 1);
    }
  }
  geometry.setIndex(index);
  const ring = new Mesh(geometry, ringMaterial);
  ring.name = 'sea';
  ring.frustumCulled = false;
  ring.renderOrder = 5;
  let shaped = NaN;

  return {
    level,
    material,
    object: ring,
    beyond,
    light(light: SkyLight) {
      sky.value = light.map;
      toSun.value.copy(light.toSun);
      sunlight.value.copy(light.sunlight.color).multiplyScalar(light.sunlight.strength);
    },
    /** The ring ends where the sky begins: lower than the eye, the further up it is. */
    update(eye: Vector3) {
      ring.position.set(eye.x, 0, eye.z);
      const up = Math.max(eye.y - level, 0.5);
      if (Math.abs(up - shaped) < 0.02) return;
      shaped = up;
      const last = Math.max(level, eye.y - Math.sqrt((2 * up) / EARTH) * RING[2]);
      const heights = [level - 3, level, last];
      for (let k = 0; k <= AROUND; k++) {
        const a = (k / AROUND) * Math.PI * 2;
        for (let r = 0; r < RING.length; r++) points.setXYZ(k * RING.length + r, Math.cos(a) * RING[r]!, heights[r]!, Math.sin(a) * RING[r]!);
      }
      points.needsUpdate = true;
    },
    dispose() {
      waves.dispose();
      nothing.dispose();
      material.dispose();
      ringMaterial.dispose();
      geometry.dispose();
    },
  };
}
