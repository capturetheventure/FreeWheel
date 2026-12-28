import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, If, abs, attribute, color, float, mix, normalWorldGeometry, normalize, positionWorld, sin, smoothstep, texture, time, vec2, vec3,
} from 'three/tsl';
import { shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';
import { throughWater } from './water';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Pale granite, warm where the weather has got at it, grey and black where water runs and lichen grows. */
export function graniteColor(textures: WorldTextures, position: Vec3, normal: Vec3): Vec3 {
  const facing = abs(normal);
  // Seen from the side it faces most.
  const from = facing.y.greaterThan(0.6).select(
    position.xz, facing.x.greaterThan(facing.z).select(position.zy, position.xy),
  ) as unknown as Vec2;
  const grain = texture(textures.noise, from.div(2.1));
  const broad = texture(textures.noise, from.div(57).add(0.13));
  const patches = texture(textures.noise, from.div(19).add(0.6));
  const streaks = texture(textures.noise, vec2(from.x.div(13), from.y.div(95)));
  const pale = mix(color(0xa8937d), color(0xc9b29a), broad.b);
  const rusty = mix(pale, color(0xb5764a), smoothstep(0.46, 0.76, patches.b.mul(0.4).add(broad.g.mul(0.6))).mul(0.6));
  const grey = mix(rusty, color(0x77716a), smoothstep(0.44, 0.7, broad.r.mul(0.45).add(patches.g.mul(0.55))).mul(0.65));
  const wet = smoothstep(0.55, 0.7, streaks.g).mul(smoothstep(0.55, 0.85, normal.y).oneMinus());
  return mix(grey, color(0x4a4541), wet.mul(0.6)).mul(shade(grain.g, 0.35)).mul(shade(grain.r, 0.3)) as unknown as Vec3;
}

/** Boulders and domes of it, dry, wet and under water. */
export function createGraniteMaterial(textures: WorldTextures, level: number): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ metalness: 0 });
  /** See `Body`. */
  const relief = attribute<'vec4'>('relief', 'vec4');
  const depth = float(level).sub(positionWorld.y).toVar() as unknown as Float;
  const facing = normalWorldGeometry.xz.abs().pow(vec2(5)).toVar();
  const east = facing.x.div(facing.x.add(facing.y).add(1e-5)).toVar();
  const upright = (width: number) => mix(
    texture(textures.rock, positionWorld.xy.div(width)), texture(textures.rock, positionWorld.zy.div(width).add(0.41)), east,
  ) as unknown as Node<'vec4'>;
  const top = smoothstep(0.55, 0.8, normalWorldGeometry.y);
  const close = mix(upright(5.3), texture(textures.rock, positionWorld.xz.div(6.1)), top).toVar() as unknown as Node<'vec4'>;
  const mottle = texture(textures.noise, positionWorld.xz.div(9).add(positionWorld.y.div(7)));

  material.colorNode = Fn(() => {
    const result = vec3(graniteColor(textures, positionWorld as unknown as Vec3, normalWorldGeometry as unknown as Vec3)).toVar();
    // No two of them weathered alike.
    result.mulAssign(mix(vec3(0.86, 0.87, 0.9), vec3(1.1, 1.0, 0.9), relief.z));
    result.mulAssign(shade(close.b, 0.22));
    // Dirt and moss in the joints.
    result.assign(mix(result, color(0x3a332b), relief.w.mul(0.5)));
    // Above the water a black band, where it never dries, with rust over it.
    const height = depth.negate().add(mottle.g.sub(0.5).mul(1.6));
    result.assign(mix(result, color(0x9c5a30).mul(shade(mottle.r, 0.5)), smoothstep(1.2, 2.2, height).mul(smoothstep(2.6, 4.2, height).oneMinus()).mul(0.4)));
    result.assign(mix(result, color(0x2b2622), smoothstep(0.7, 1.7, height).oneMinus().mul(0.8)));
    // Waves break into foam against it.
    const surge = sin(time.mul(0.8).add(positionWorld.x.mul(0.13)).add(positionWorld.z.mul(0.09))).mul(0.16);
    const lick = smoothstep(0.02, 0.3, depth.negate().sub(surge).add(mottle.b.sub(0.5).mul(0.7))).oneMinus();
    result.assign(mix(result, color(0xeef2f2), lick.mul(smoothstep(0.42, 0.56, mottle.r.mul(0.5).add(mottle.g.mul(0.5)))).mul(0.85)));
    result.mulAssign(mix(float(0.25), 1, relief.x));
    If(depth.greaterThan(0), () => {
      const weedy = mix(result.mul(0.5), color(0x27301f), smoothstep(0.3, 2, depth).mul(0.75));
      result.assign(throughWater(weedy as unknown as Vec3, depth));
    });
    return result;
  })();
  const tilt = slope(close).mul(0.22);
  const bump = mix(vec3(tilt.x.mul(east.oneMinus()), tilt.y, tilt.x.mul(east)), vec3(tilt.x, 0, tilt.y), top);
  material.normalNode = toView(normalize(normalWorldGeometry.add(bump)) as unknown as Vec3);
  material.roughnessNode = mix(float(0.92), 0.42, smoothstep(-1.1, -0.3, depth));
  material.aoNode = relief.x.mul(0.8).add(0.2);
  return material;
}
