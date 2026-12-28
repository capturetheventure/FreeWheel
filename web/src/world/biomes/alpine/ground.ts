import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn,
  If,
  attribute,
  cameraPosition,
  color,
  float,
  length,
  max,
  mix,
  normalWorldGeometry,
  normalize,
  positionWorld,
  smoothstep,
  texture,
  vec3,
} from 'three/tsl';
import { meadowColor, shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';
import type { Biome, Setting } from '../biome';
import { limestone } from './rock';

type Vec3 = Node<'vec3'>;

/** Snow stays from about here up, metres above the tree line; lower in the shade. */
const SNOWLINE = 520;

/**
 * Ground in limestone country: alpine turf, forest floor, scree, and rock in
 * level beds, cut by upright cracks and stained by the water that runs down it.
 */
export function createAlpineGroundMaterial(
  textures: WorldTextures,
  { meadow }: Biome,
  { treeline }: Setting,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const at = positionWorld.xz;
  /** Wood, farmland, near the road, scree. */
  const cover = attribute<'vec4'>('cover', 'vec4');
  const flatness = normalWorldGeometry.y;
  const distance = length(positionWorld.sub(cameraPosition)).toVar();
  const above = positionWorld.y.sub(treeline);

  const turf = texture(textures.turf, at.div(3.3));
  const mottle = texture(textures.noise, at.div(19));
  const broad = texture(textures.noise, at.div(310));
  const uneven = mottle.g.sub(0.5);

  // Turf holds on up to about 40 degrees, loose stones do not lie much steeper.
  const rocky = smoothstep(0.7, 0.79, flatness.add(uneven.mul(0.2))).oneMinus()
    // A slope of loose stones is steep as well, but has no beds.
    .mul(smoothstep(0.6, 0.95, cover.w).oneMinus())
    .toVar();
  const stony = smoothstep(0.32, 0.68, cover.w.add(uneven.mul(0.9)).add(turf.a.sub(0.3).mul(0.25)))
    // Bare stone looks out of the turf here and there.
    .max(smoothstep(0.63, 0.7, mottle.r.mul(0.55).add(broad.b.mul(0.45))).mul(cover.x.oneMinus()).mul(0.8))
    .max(smoothstep(0.79, 0.88, flatness.add(uneven.mul(0.2))).oneMinus().mul(0.75))
    .toVar();
  const rock = limestone(textures);
  const loose = texture(textures.gravel, at.div(3.1));
  const rubble = texture(textures.gravel, at.div(11).add(0.2));

  material.colorNode = Fn(() => {
    const grass = meadowColor(textures, meadow, treeline, positionWorld)
      .mul(shade(turf.b, 0.75))
      .mul(shade(mottle.g, 0.4));
    const result = vec3(grass).toVar();

    // From a distance a pasture is a patchwork: lush hollows, dry knolls, drifts of flowers.
    const away = smoothstep(35, 200, distance);
    const drifts = texture(textures.noise, at.div(127).add(0.4));
    const hollow = smoothstep(0.5, 0.68, drifts.r.mul(0.6).add(broad.r.mul(0.4)));
    const knoll = smoothstep(0.52, 0.68, drifts.b.mul(0.55).add(broad.g.mul(0.45)));
    result.assign(mix(result, result.mul(vec3(0.42, 0.56, 0.5)), hollow.mul(away)));
    result.assign(mix(result, color(0x8f8250).mul(shade(turf.b, 0.6)), knoll.mul(away).mul(0.7)));
    const bloom = smoothstep(0.6, 0.72, drifts.g.add(uneven.mul(0.3))).mul(smoothstep(0.45, 0.7, turf.a));
    result.assign(mix(result, color(meadow.flowers[0]), bloom.mul(away).mul(0.28)));
    // Paths that cattle and walkers trod.
    const path = smoothstep(0.004, 0.011, texture(textures.noise, at.div(420).add(0.15)).g.sub(0.5).abs()).oneMinus();
    result.assign(mix(result, color(0x9a8d72).mul(shade(turf.b, 0.6)), path.mul(cover.x.oneMinus()).mul(smoothstep(0.5, 0.6, broad.r)).mul(0.5)));

    If(cover.x.greaterThan(0.01), () => {
      const litter = mix(color(0x3d3a1e), color(0x5e4a2c), mottle.r.mul(0.6).add(turf.a.mul(0.5)));
      const crowns = texture(textures.noise, at.div(210));
      const canopy = mix(color(0x18240f), color(0x34461c), crowns.r.mul(0.6).add(crowns.g.mul(0.4)));
      const covered = mix(litter.mul(shade(turf.b, 0.7)), canopy, smoothstep(120, 500, distance));
      result.assign(mix(result, covered, cover.x.mul(0.94)));
    });

    // Trodden and washed out beside the road.
    const worn = turf.a.mul(0.6).mul(cover.z.mul(0.5).add(smoothstep(-100, 250, above).mul(0.4)));
    const pale = mix(color(0x86827a), color(0xb2aca1), broad.g.mul(0.5).add(mottle.b.mul(0.5)));
    result.assign(mix(result, pale.mul(0.8).mul(shade(turf.b, 0.6)), worn.clamp(0, 1)));

    If(stony.greaterThan(0.01), () => {
      // Coarse blocks lie at the foot and in drifts, finer stuff above; from afar it all runs together.
      const tongues = texture(textures.noise, at.div(150).add(0.2));
      const blocks = texture(textures.gravel, at.yx.div(39).add(0.3));
      const near = smoothstep(150, 900, distance).oneMinus();
      const stones = mix(color(0x8d8a86), color(0xaea698), tongues.b.mul(0.7).add(mottle.b.mul(0.3))).mul(0.72)
        .mul(shade(loose.b, 0.8))
        .mul(shade(rubble.b, 0.9))
        .mul(shade(blocks.b, 0.9))
        .mul(shade(tongues.g, 0.5))
        .mul(shade(mottle.g, near.mul(0.35).add(0.1)));
      result.assign(mix(result, stones, stony));
    });

    If(rocky.greaterThan(0.01), () => {
      result.assign(mix(result, rock.color(distance as unknown as Node<'float'>, mottle.b as unknown as Node<'float'>)
        .mul(rock.cracks.mul(0.75).oneMinus()).mul(0.85), rocky));
    });

    // Old snow on ledges and in hollows, first where the sun hardly comes.
    const shaded = normalWorldGeometry.z.negate().mul(0.8).add(flatness.oneMinus().mul(0.3));
    const lasting = above.sub(SNOWLINE).div(420).add(shaded).add(broad.g.sub(0.5).mul(3.2)).add(uneven.mul(0.6));
    const snow = smoothstep(0.55, 0.68, lasting)
      .mul(smoothstep(0.74, 0.86, flatness))
      .mul(smoothstep(60, 190, above))
      .mul(cover.z.oneMinus());
    result.assign(mix(result, color(0xe9eef3), snow));
    return result;
  })();

  const bump = Fn(() => {
    const lying = slope(turf).mul(0.55).toVar();
    If(stony.greaterThan(0.01), () => {
      lying.assign(mix(lying, slope(loose).mul(0.6).add(slope(rubble).mul(0.7)), stony));
    });
    const tilt = vec3(lying.x, 0, lying.y).toVar();
    If(rocky.greaterThan(0.01), () => {
      // The land is drawn in large cells: broken faces have to come from the material.
      tilt.assign(mix(tilt, rock.tilt().mul(1.7), rocky));
    });
    return tilt;
  })();
  material.normalNode = toView(normalize(normalWorldGeometry.add(bump)) as unknown as Vec3);
  material.aoNode = max(shade(turf.b, 0.5), stony).clamp(0.4, 1).mul(cover.x.mul(0.45).oneMinus());
  material.roughnessNode = float(1);
  return material;
}
