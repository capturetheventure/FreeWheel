import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, If, attribute, cameraPosition, color, float, length, mix, normalWorldGeometry, normalize, positionWorld, smoothstep, texture, vec3,
} from 'three/tsl';
import { earthColor, meadowColor, shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';
import type { Biome } from '../biome';

type Vec3 = Node<'vec3'>;

/** Red earth and orange sand, with dry grass on it, and scrub where the plain runs out into the haze. */
export function createOutbackGroundMaterial(textures: WorldTextures, { meadow, road }: Biome): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const at = positionWorld.xz;
  /** Wood, farmland, near the road, bare earth. */
  const cover = attribute<'vec4'>('cover', 'vec4');
  const distance = length(positionWorld.sub(cameraPosition)).toVar();
  const turf = texture(textures.turf, at.div(3.3));
  const grit = texture(textures.gravel, at.div(1.1));
  const mottle = texture(textures.noise, at.div(17));
  const broad = texture(textures.noise, at.div(410));
  const middle = texture(textures.noise, at.div(83).add(0.3));

  material.colorNode = Fn(() => {
    // Beside the road graders have scraped it all off.
    const kept = cover.z.oneMinus().toVar();
    const earth = earthColor(textures, road.earth!.verge, at);
    // Drifts of paler sand.
    const sand = smoothstep(0.52, 0.66, broad.b.mul(0.6).add(middle.b.mul(0.4)));
    const result = vec3(mix(earth, color(0xb8672f), sand.mul(0.7).mul(kept))).toVar();
    const near = smoothstep(18, 90, distance).oneMinus().toVar();
    result.mulAssign(shade(grit.b, near.mul(0.32).add(0.06)));

    // Dry grass: close by it is the tufts that show, further off the ground has to.
    const grown = cover.w.oneMinus().mul(kept);
    const patchy = smoothstep(0.32, 0.62, turf.b.mul(0.55).add(mottle.r.mul(0.45)));
    const grass = meadowColor(textures, meadow, Infinity, positionWorld).mul(shade(turf.b, 0.6));
    result.assign(mix(result, grass, grown.mul(mix(patchy.mul(0.3), float(0.36), smoothstep(60, 300, distance)))));

    If(cover.x.greaterThan(0.01), () => {
      const litter = mix(color(0x5c3a20), color(0x7a4a26), mottle.b).mul(shade(turf.b, 0.6));
      result.assign(mix(result, litter, cover.x.mul(0.55)));
    });
    // Beyond the last plant that is drawn, scrub covers more and more of what is seen at so flat an angle.
    const scrub = texture(textures.noise, at.div(240).add(0.6));
    const covers = smoothstep(500, 3600, distance).mul(0.62).mul(shade(scrub.g, 1.1)).clamp(0, 0.85);
    result.assign(mix(result, color(0x4c4a2b), covers));
    return result;
  })();
  const bump = slope(turf).mul(0.3).add(slope(grit).mul(smoothstep(20, 110, distance).oneMinus().mul(0.4)));
  material.normalNode = toView(normalize(normalWorldGeometry.add(vec3(bump.x, 0, bump.y))) as unknown as Vec3);
  material.aoNode = shade(turf.b, 0.35).clamp(0.5, 1).mul(cover.x.mul(0.25).oneMinus());
  return material;
}
