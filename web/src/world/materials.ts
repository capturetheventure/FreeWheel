import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  color,
  cos,
  float,
  floor,
  fract,
  length,
  mix,
  normalWorldGeometry,
  normalize,
  positionWorld,
  sin,
  smoothstep,
  texture,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Biome, Meadow, Setting } from './biomes/biome';
import { FIELD_ANGLE, FIELD_DEPTH, FIELD_TABLE, FIELD_WIDTH } from './landcover';
import type { WorldTextures } from './textures';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Brightness stored in a surface texture, as a factor around 1. */
export const shade = (stored: Float, contrast: number | Float): Float =>
  stored.sub(0.5).mul(typeof contrast === 'number' ? contrast * 2 : contrast.mul(2)).add(1);

/** Slope stored in a surface texture. */
export const slope = (packed: Node<'vec4'>): Vec2 => packed.xy.mul(2).sub(1);

export const toView = (worldNormal: Vec3): Vec3 =>
  normalize(cameraViewMatrix.mul(vec4(worldNormal, 0)).xyz);

/** Colour of a meadow at a place. The blades of grass use it too, so they match the ground. */
export function meadowColor(
  textures: WorldTextures,
  meadow: Meadow,
  /** Height above sea level where the trees end, or Infinity. */
  treeline: number,
  position: Vec3,
  /** Vertex shaders have no derivatives to choose a mip level by. */
  inVertexShader = false,
): Vec3 {
  const at = position.xz;
  const read = (scale: number) => {
    const node = texture(textures.noise, at.div(scale));
    return inVertexShader ? node.level(float(0)) : node;
  };
  const broad = read(760).b;
  const patch = read(93).g;
  const dry = smoothstep(0.42, 0.66, broad.mul(0.62).add(patch.mul(0.38)));
  const green = mix(color(meadow.green[0]), color(meadow.green[1]), patch);
  const low = mix(green, color(meadow.dry), dry.mul(0.75));
  if (treeline === Infinity) return low;
  const above = smoothstep(-160, 190, position.y.sub(treeline).add(broad.sub(0.5).mul(260)));
  return mix(low, color(meadow.high), above.mul(0.8));
}

export function createGroundMaterial(
  textures: WorldTextures,
  { meadow }: Biome,
  /** The farmed land ends and mountains begin some way above the start. */
  { start: valley }: Setting,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const at = positionWorld.xz;
  const cover = attribute<'vec4'>('cover', 'vec4');
  const flatness = normalWorldGeometry.y;
  const distance = length(positionWorld.sub(cameraPosition)).toVar();

  const turf = texture(textures.turf, at.div(3.3));
  const mottle = texture(textures.noise, at.div(19));
  const height = positionWorld.y.sub(valley);

  // How far each kind of ground reaches is decided by its slope and height,
  // roughened by noise so the borders are never a clean line.
  const uneven = mottle.g.sub(0.5);
  const rocky = smoothstep(0.7, 0.8, flatness.add(uneven.mul(0.22)))
    .oneMinus()
    .max(smoothstep(500, 900, height.add(uneven.mul(420))).mul(0.8))
    .toVar();
  const bare = smoothstep(0.8, 0.88, flatness.add(uneven.mul(0.2))).oneMinus();

  material.colorNode = Fn(() => {
    const grass = meadowColor(textures, meadow, Infinity, positionWorld)
      .mul(shade(turf.b, 0.75))
      .mul(shade(mottle.g, 0.4));
    const result = vec3(grass).toVar();

    If(cover.y.greaterThan(0.01), () => {
      result.assign(mix(result, fieldColor(textures, meadow, at, turf, distance), cover.y));
    });

    If(cover.x.greaterThan(0.01), () => {
      // Under trees: leaf litter. From far away the same ground is canopy.
      const litter = mix(color(0x3a3a1c), color(0x54432a), mottle.r.mul(0.6).add(turf.a.mul(0.5)));
      const crowns = texture(textures.noise, at.div(210));
      const canopy = mix(color(0x1d2c10), color(0x3f5420), crowns.r.mul(0.7).add(crowns.g.mul(0.3)));
      const covered = mix(litter.mul(shade(turf.b, 0.7)), canopy, smoothstep(250, 900, distance));
      result.assign(mix(result, covered, cover.x.mul(0.92)));
    });

    // Soil and stones showing through beside the road and on banks.
    const soil = color(0x6d5a3f).mul(shade(turf.b, 0.6));
    const worn = turf.a.mul(0.55).mul(cover.z.mul(0.5).add(0.25)).add(bare.mul(0.45));
    result.assign(mix(result, soil, worn.clamp(0, 1)));

    If(rocky.greaterThan(0.01), () => {
      // Seen from the side it faces most, so that cliffs aren't smeared.
      const side = abs(normalWorldGeometry.x).greaterThan(abs(normalWorldGeometry.z));
      const face = side.select(positionWorld.zy, positionWorld.xy) as unknown as Vec2;
      const near = texture(textures.rock, face.div(4.2));
      // Layers, a little tilted, and stains across them.
      const layers = texture(textures.noise, vec2(face.x.div(95), face.y.add(face.x.mul(0.16)).div(17)));
      const stains = texture(textures.noise, face.div(43));
      const rock = mix(color(0x6f6a62), color(0x978b78), layers.g)
        .mul(shade(near.b, 0.55))
        .mul(shade(layers.b, 0.8))
        .mul(shade(stains.g, 0.5));
      result.assign(mix(result, rock, rocky));
    });
    return result;
  })();

  const bump = slope(turf).mul(0.55).mul(rocky.mul(0.8).oneMinus());
  material.normalNode = toView(
    normalize(normalWorldGeometry.add(vec3(bump.x, 0, bump.y))) as unknown as Vec3,
  );
  // Light hardly reaches the ground inside a wood or between blades of grass.
  material.aoNode = shade(turf.b, 0.5).clamp(0.4, 1).mul(cover.x.mul(0.45).oneMinus());
  return material;
}

/** Crops in stripes and blocks; the same fields as `fieldEdge` in `landcover.ts`. */
function fieldColor(
  textures: WorldTextures,
  meadow: Meadow,
  at: Vec2,
  turf: Node<'vec4'>,
  distance: Float,
): Vec3 {
  const c = Math.cos(FIELD_ANGLE);
  const s = Math.sin(FIELD_ANGLE);
  const u = at.x.mul(c).add(at.y.mul(s));
  const v = at.y.mul(c).sub(at.x.mul(s));
  const row = floor(v.div(FIELD_DEPTH));
  const texel = (x: Float, y: Float) =>
    texture(textures.fields, vec2(x, y).add(0.5).div(FIELD_TABLE)).level(float(0));
  const rowData = texel(float(0), row);
  const width = rowData.r.add(1).mul(FIELD_WIDTH);
  const along = u.div(width).add(rowData.g.mul(8));
  const field = texel(floor(along), row).toVar();
  const crop = field.b;

  const pasture = meadowColor(textures, meadow, Infinity, positionWorld);
  const mown = mix(color(0x7f8d43), color(0x99a055), field.a);
  const wheat = mix(color(0xb39a55), color(0xc4ab69), field.a);
  const young = mix(color(0x4f7a26), color(0x6a8f34), field.a);
  const earth = mix(color(0x6b533a), color(0x7d6548), field.a);
  const chosen = mix(
    mix(mix(pasture, mown, crop.greaterThan(0.34).toFloat()), wheat, crop.greaterThan(0.55).toFloat()),
    mix(young, earth, crop.greaterThan(0.92).toFloat()),
    crop.greaterThan(0.76).toFloat(),
  );
  // Drill rows close up, the tractor's passes from further away.
  const rows = sin(v.mul(2 * Math.PI / 0.75)).mul(smoothstep(8, 35, distance).oneMinus().mul(0.16));
  const passes = sin(v.mul(2 * Math.PI / 9)).mul(0.055);
  const tilled = crop.greaterThan(0.34).toFloat();
  const border = fract(along);
  const edge = border.min(border.oneMinus()).mul(width).min(
    fract(v.div(FIELD_DEPTH)).sub(0.5).abs().oneMinus().sub(0.5).mul(FIELD_DEPTH),
  );
  return mix(
    pasture.mul(0.85),
    chosen.mul(rows.add(passes).mul(tilled).add(1)),
    smoothstep(0.5, 1.6, edge),
  ).mul(shade(turf.b, 0.45)) as unknown as Vec3;
}

/** Sway of a plant in the wind, metres. `phase` keeps neighbours out of step. */
export function sway(time: Float, phase: Float, amount: Float): Vec3 {
  const gust = sin(time.mul(0.6).add(phase.mul(0.05))).mul(0.5).add(0.6);
  return vec3(
    sin(time.mul(1.7).add(phase)).mul(gust),
    0,
    cos(time.mul(1.3).add(phase.mul(1.3))).mul(gust).mul(0.6),
  ).mul(amount) as unknown as Vec3;
}

/** Bare earth in two shades, the same on the plain and on the verge of a road. */
export function earthColor(textures: WorldTextures, [dark, light]: readonly [number, number], at: Node<'vec2'>): Node<'vec3'> {
  const mottle = texture(textures.noise, at.div(17));
  const middle = texture(textures.noise, at.div(83).add(0.3));
  return mix(color(dark), color(light), smoothstep(0.35, 0.65, middle.g.mul(0.6).add(mottle.b.mul(0.4))))
    .mul(shade(mottle.g, 0.35)) as unknown as Node<'vec3'>;
}
