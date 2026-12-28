import { MeshStandardNodeMaterial, type DataTexture, type Node } from 'three/webgpu';
import {
  Fn,
  attribute,
  cameraPosition,
  color,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  length,
  mix,
  normalWorldGeometry,
  normalize,
  positionWorld,
  smoothstep,
  texture,
  vec2,
  vec3,
} from 'three/tsl';
import { shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';
import type { Biome, Setting } from '../biome';

type Float = Node<'float'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/**
 * Limestone seen from the front, whichever way a wall faces: from the east or
 * west and from the north or south, and round a corner a bit of both.
 */
export function limestone(textures: WorldTextures) {
  const facing = normalWorldGeometry.xz.abs().pow(vec2(6)).toVar();
  const east = facing.x.div(facing.x.add(facing.y).add(1e-5)).toVar();
  // Beds sag and joints lean: straight ones would look like a wall somebody built.
  const bent = texture(textures.noise, positionWorld.xz.add(positionWorld.yy.mul(0.7)).div(260)).rg.sub(0.5).mul(vec2(20, 26)).toVar();
  /** A texture on upright things, `width` metres wide and `height` high. */
  const upright = (map: DataTexture, width: number, shift = 0, height = width) => {
    const size = vec2(width, height);
    return mix(
      texture(map, positionWorld.xy.add(bent).div(size).add(shift)),
      texture(map, positionWorld.zy.add(bent).div(size).add(shift + 0.41)),
      east,
    ) as unknown as Vec4;
  };
  // The same broken face in three sizes: whole pillars to see from the next
  // valley, blocks to look up at, and stones to touch.
  const large = upright(textures.limestone, 173, 0.23, 210).toVar();
  const middle = upright(textures.limestone, 47, 0.61).toVar();
  const close = upright(textures.limestone, 11.3, 0.37).toVar();

  return {
    cracks: large.a.mul(0.6).max(middle.a.mul(0.75)).max(close.a.mul(0.5)) as unknown as Float,
    /** `tone` is a number from 0 to 1 that belongs to a pillar: they are not all of one age. */
    color(distance: Float, tone: Float): Vec3 {
      const far = smoothstep(500, 3000, distance);
      const stain = upright(textures.noise, 540, 0.1, 420).toVar();
      const patches = upright(textures.noise, 130, 0.7, 210).toVar();
      // Old rock is grey, younger rock cream.
      const age = stain.g.mul(0.55).add(patches.b.mul(0.3)).add(tone.mul(0.15));
      const rock = mix(color(0x716f6d), color(0x96918a), smoothstep(0.42, 0.6, age));
      // Where whole slabs fell out it is ochre and pink, and palest where that was not long ago.
      const broken = patches.g.mul(0.35).add(stain.b.mul(0.5)).add(tone.oneMinus().mul(0.15)).add(large.b.sub(0.5).mul(0.3));
      const warm = mix(color(0x967e60), color(0x947c70), smoothstep(0.4, 0.6, stain.r.mul(0.3).add(patches.r.mul(0.2)).add(stain.a.mul(0.5))));
      const ochre = mix(rock, warm, smoothstep(0.47, 0.6, broken).mul(0.75));
      const fresh = mix(ochre, color(0xaca291), smoothstep(0.62, 0.68, broken).mul(0.6));
      // Where water runs, the wall is grey to black, in long streaks.
      const streaks = upright(textures.noise, 170, 0.2, 2100);
      const fine = upright(textures.noise, 41, 0.5, 700);
      const wet = smoothstep(0.52, 0.68, streaks.g.mul(0.5).add(fine.g.mul(0.5)));
      // Beds of darker and lighter rock run through the whole mountain, level but for a sag.
      const beds = texture(textures.noise, vec2(positionWorld.x.add(positionWorld.z).div(2600), positionWorld.y.add(bent.y).div(330)));
      return mix(fresh, color(0x4d4845), wet.mul(0.5))
        .mul(shade(beds.g, 0.55))
        .mul(shade(large.b, mix(float(0.75), 0.9, far)))
        .mul(shade(middle.b, 0.8))
        .mul(shade(close.b, mix(float(0.8), 0.3, far))) as unknown as Vec3;
    },
    /** How the relief of the rock tilts the normal: along the face, and up. */
    tilt(): Vec3 {
      const relief = slope(large).mul(0.55).add(slope(middle).mul(0.6)).add(slope(close).mul(0.45));
      return vec3(relief.x.mul(east.oneMinus()), relief.y, relief.x.mul(east)) as unknown as Vec3;
    },
  };
}

/** For the walls that `carve.ts` makes. */
export function createCragMaterial(
  textures: WorldTextures,
  { meadow }: Biome,
  { treeline }: Setting,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  /** See `Rock`: how much sky, hollow or standing out, which pillar, how close to the land. */
  const relief = attribute<'vec4'>('relief', 'vec4');
  const distance = length(positionWorld.sub(cameraPosition)).toVar() as unknown as Float;
  const flatness = normalWorldGeometry.y;
  const rock = limestone(textures);
  const sky = relief.x;

  material.colorNode = Fn(() => {
    const mottle = texture(textures.noise, positionWorld.xz.div(43));
    const broad = texture(textures.noise, positionWorld.xz.div(230));
    const result = vec3(rock.color(distance, relief.z as unknown as Float)).toVar();
    // Edges are chipped and pale, dirt and damp stay in the corners.
    const stands = relief.y.sub(0.5).mul(2);
    result.mulAssign(stands.clamp(-0.6, 0.25).mul(0.9).add(1));
    result.mulAssign(rock.cracks.mul(0.45).oneMinus());
    // Rubble lies on the ledges, turf where they are wide and not too high, and old snow above.
    const ledge = smoothstep(0.46, 0.68, flatness.add(mottle.g.sub(0.5).mul(0.35)));
    // Seen from afar a ledge is a line of light and shade, not one bright thread of dots.
    const near = smoothstep(900, 2600, distance).oneMinus().toVar();
    const rubble = mix(color(0x87827b), color(0xa59d90), mottle.b).mul(shade(mottle.g, 0.7)).mul(near.mul(0.4).add(0.6));
    const above = positionWorld.y.sub(treeline);
    const green = smoothstep(0.42, 0.56, broad.g.add(mottle.g.sub(0.5).mul(0.5)))
      .mul(smoothstep(100, 620, above).oneMinus().mul(0.85).add(0.1));
    result.assign(mix(result, mix(rubble, color(meadow.high).mul(0.6), green), ledge));
    // Dust and splinters where the wall goes down into its scree.
    result.assign(mix(result, rubble, relief.w.pow(3).mul(0.5)));
    const snow = smoothstep(0.5, 0.62, broad.b.add(mottle.g.sub(0.5).mul(0.5)).add(smoothstep(250, 1100, above).mul(0.22)).add(normalWorldGeometry.z.mul(-0.12)))
      .mul(smoothstep(300, 520, above))
      .mul(smoothstep(0.62, 0.8, flatness))
      .mul(near.mul(0.75).add(0.25));
    result.assign(mix(result, color(0xdfe5ec), snow));
    // Clefts are dark however the sun stands: they hardly see the sky.
    return result.mul(mix(float(0.36), 1, smoothstep(0, 0.55, sky)));
  })();
  material.normalNode = Fn(() => {
    // Rock breaks in faces: part of the light goes by the triangles, not by the smooth surface between them.
    const face = normalize(cross(dFdx(positionWorld), dFdy(positionWorld))).toVar();
    face.mulAssign(dot(face, normalWorldGeometry).sign());
    return toView(normalize(mix(normalWorldGeometry, face, 0.55).add(rock.tilt())) as unknown as Vec3);
  })();
  material.aoNode = sky.mul(0.9).add(0.1);
  return material;
}
