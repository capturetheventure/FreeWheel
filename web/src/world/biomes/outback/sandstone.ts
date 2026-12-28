import { MeshStandardNodeMaterial, type DataTexture, type Node } from 'three/webgpu';
import {
  Fn, attribute, cameraPosition, color, float, length, mix, normalWorldGeometry, normalize, positionWorld, smoothstep, texture, vec2, vec3,
} from 'three/tsl';
import { shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';

type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/** Red sandstone: a rusty skin, dark where water runs down it, bright where it flaked off. */
export function createSandstoneMaterial(textures: WorldTextures): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  /** See `Skin`: how much sky, how far up, which bulge, how close to the ground. */
  const relief = attribute<'vec4'>('relief', 'vec4');
  const flatness = normalWorldGeometry.y;
  const facing = normalWorldGeometry.xz.abs().pow(vec2(5)).toVar();
  const east = facing.x.div(facing.x.add(facing.y).add(1e-5)).toVar();
  /** A texture on upright things, `width` metres wide and `height` high. */
  const upright = (map: DataTexture, width: number, shift = 0, height = width) => {
    const size = vec2(width, height);
    return mix(
      texture(map, positionWorld.xy.div(size).add(shift)),
      texture(map, positionWorld.zy.div(size).add(shift + 0.41)),
      east,
    ) as unknown as Vec4;
  };
  const close = upright(textures.rock, 9, 0.2, 12).toVar();
  const pitted = upright(textures.rock, 41, 0.6, 33).toVar();

  material.colorNode = Fn(() => {
    const distance = length(positionWorld.sub(cameraPosition));
    const far = smoothstep(400, 2600, distance);
    const broad = upright(textures.noise, 610, 0.1, 380).toVar();
    const patches = upright(textures.noise, 120, 0.7, 170).toVar();
    const rust = mix(color(0x8a3b1b), color(0xab5428), smoothstep(0.35, 0.65, broad.b.mul(0.5).add(patches.g.mul(0.3)).add(relief.z.mul(0.2))));
    const result = vec3(rust).toVar();
    // Flakes came off not long ago.
    result.assign(mix(result, color(0xbd7040), smoothstep(0.56, 0.68, patches.b.mul(0.6).add(broad.g.mul(0.4))).mul(0.55)));
    // Long dark streaks below the places where rain gathers.
    const streaks = upright(textures.noise, 95, 0.2, 1500);
    const fine = upright(textures.noise, 43, 0.5, 520);
    const wet = smoothstep(0.5, 0.66, streaks.g.mul(0.65).add(fine.g.mul(0.35)));
    const steep = smoothstep(0.85, 0.6, flatness);
    result.assign(mix(result, color(0x451d14), wet.mul(steep).mul(0.5)));
    // Beds, tilted, hardly to be seen.
    const beds = texture(textures.noise, vec2(positionWorld.x.add(positionWorld.z).div(2300), positionWorld.y.add(positionWorld.x.mul(0.18)).div(210)));
    result.mulAssign(shade(beds.g, 0.45));
    result.mulAssign(shade(pitted.b, mix(float(0.5), 0.3, far)));
    result.mulAssign(shade(close.b, mix(float(0.55), 0.12, far)));
    // The top is bleached, with a little growing in its hollows.
    const top = smoothstep(0.7, 0.94, flatness);
    const mottle = texture(textures.noise, positionWorld.xz.div(61));
    result.assign(mix(result, color(0x9a5636).mul(shade(mottle.g, 0.6)), top.mul(0.55)));
    result.assign(mix(result, color(0x6d6a3e), top.mul(smoothstep(0.55, 0.65, mottle.b)).mul(0.5)));
    // Sand has blown against the foot.
    result.assign(mix(result, color(0x8c3510), relief.w.pow(2).mul(0.6)));
    return result.mul(mix(float(0.3), 1.04, relief.x));
  })();
  const tilt = slope(pitted).mul(0.28).add(slope(close).mul(0.3));
  material.normalNode = toView(
    normalize(normalWorldGeometry.add(vec3(tilt.x.mul(east.oneMinus()), tilt.y, tilt.x.mul(east)))) as unknown as Vec3,
  );
  material.aoNode = relief.x.mul(0.85).add(0.15);
  return material;
}
