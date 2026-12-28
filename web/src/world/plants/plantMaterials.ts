import {
  DoubleSide,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  Vector3,
  type Node,
  type Texture,
  type UniformNode,
} from 'three/webgpu';
import {
  abs,
  attribute,
  atan,
  color,
  float,
  floor,
  fract,
  interleavedGradientNoise,
  length,
  mix,
  modelWorldMatrix,
  normalGeometry,
  normalize,
  positionGeometry,
  positionWorld,
  screenCoordinate,
  smoothstep,
  texture,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { sway, toView } from '../materials';
import { ONLY_HILLS } from '../shadows';
import type { WorldTextures } from '../textures';
import type { TreeModel } from './treeModels';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/** Values shared by all plants, set once per frame. */
export interface PlantUniforms {
  /** Where the player's camera is. In shadow passes the built-in one is the sun's. */
  viewer: UniformNode<'vec3', Vector3>;
  time: UniformNode<'float', number>;
  toSun: UniformNode<'vec3', Vector3>;
}

/** Distances between which one version of a plant fades into the next. */
export type Band = readonly [from: number, to: number];

/** Per plant: position (relative to the mesh) and scale. */
const place = () => attribute<'vec4'>('place', 'vec4');
/** Per plant: cosine and sine of its turn, colour tone, height relative to width. */
const vary = () => attribute<'vec4'>('vary', 'vec4');

const turn = (v: Vec3): Vec3 => {
  const { x: c, y: s } = vary();
  return vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s))) as unknown as Vec3;
};

const plantOrigin = (): Vec3 =>
  modelWorldMatrix.mul(vec4(place().xyz, 1)).xyz as unknown as Vec3;

function viewDistance(uniforms: PlantUniforms): Float {
  return length(plantOrigin().xz.sub(uniforms.viewer.xz));
}

/**
 * Swaps versions of a plant pixel by pixel over a few metres of distance.
 * Both use the same pattern, one the inverse of the other, so together they
 * always cover the plant exactly once.
 */
function fadeMask(uniforms: PlantUniforms, appears: Band | null, vanishes: Band | null) {
  const distance = varying(viewDistance(uniforms));
  const pattern = interleavedGradientNoise(screenCoordinate.xy as unknown as Vec2).clamp(0.004, 0.996);
  let mask = pattern.greaterThan(-1);
  if (appears) mask = mask.and(pattern.lessThan(smoothstep(appears[0], appears[1], distance)));
  if (vanishes) {
    mask = mask.and(pattern.greaterThanEqual(smoothstep(vanishes[0], vanishes[1], distance)));
  }
  return mask;
}

function plantPosition(uniforms: PlantUniforms, swaying: boolean): Vec3 {
  const at = place();
  const part = attribute<'vec3'>('part', 'vec3');
  const local = positionGeometry.mul(vec3(1, vary().w, 1)).mul(at.w) as unknown as Vec3;
  const position = turn(local).add(at.xyz) as unknown as Vec3;
  if (!swaying) return position;
  const phase = at.x.mul(0.7).add(at.z.mul(0.9)).add(positionGeometry.y.mul(0.35));
  return position.add(sway(uniforms.time, phase as unknown as Float, part.y.mul(0.07))) as unknown as Vec3;
}

function plantColor(
  model: TreeModel,
  leaves: Texture,
  textures: WorldTextures,
  spray = texture(leaves, uv()),
): Vec4 {
  const part = varying(attribute<'vec3'>('part', 'vec3'));
  const tone = varying(vary().z);
  const [dark, light] = model.leaf;
  const leafColor = mix(color(dark), color(light), spray.g.mul(0.45).add(tone.mul(0.55))).mul(
    spray.r.mul(1.5).add(0.25),
  );
  const bark = texture(textures.bark, uv());
  const barkColor = color(model.bark).mul(bark.b.mul(1.3).add(0.3));
  const isLeaf = part.z.greaterThan(0.5);
  return vec4(
    isLeaf.select(leafColor, barkColor).mul(part.x.mul(0.8).add(0.2)),
    isLeaf.select(spray.a, 1),
  ) as unknown as Vec4;
}

/** What plants look like up close. */
export function createPlantMaterial(
  model: TreeModel,
  leaves: Texture,
  textures: WorldTextures,
  uniforms: PlantUniforms,
  appears: Band | null,
  vanishes: Band,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0, side: DoubleSide });
  const part = varying(attribute<'vec3'>('part', 'vec3'));
  const spray = texture(leaves, uv());
  const surface = plantColor(model, leaves, textures, spray);
  material.positionNode = plantPosition(uniforms, true);
  material.colorNode = vec4(surface.rgb.mul(throughLeaves(uniforms, part.z)), surface.a);
  material.maskNode = fadeMask(uniforms, appears, vanishes);
  // Each leaf hangs at an angle of its own and catches the light differently.
  const lean = vec3(spray.b.sub(0.5), spray.g.sub(0.5).mul(0.7), spray.b.sub(0.5).mul(spray.g.sub(0.5)).mul(3))
    .mul(part.z.mul(1.5)) as unknown as Vec3;
  const smooth = normalize(varying(turn(normalGeometry)));
  material.normalNode = leafNormal(smooth.add(lean) as unknown as Vec3, part.z, uniforms);
  material.aoNode = part.x.mul(0.75).add(0.25);
  material.alphaTest = 0.5;
  material.alphaToCoverage = true;
  return material;
}

/** Looking towards the sun, leaves glow with the yellow-green light that passes them. */
function throughLeaves({ viewer, toSun }: PlantUniforms, isLeaf: Float): Vec3 {
  const facing = normalize(positionWorld.sub(viewer)).dot(toSun);
  return mix(vec3(1), vec3(1.42, 1.3, 0.72), smoothstep(-0.1, 1, facing).mul(isLeaf)) as unknown as Vec3;
}

/** Leaves let light through: turning their normals part way to the sun does the same. */
function leafNormal(normal: Vec3, isLeaf: Float, { toSun }: PlantUniforms): Vec3 {
  return toView(
    normalize(normalize(normal).add(toSun.mul(isLeaf.mul(0.42)))) as unknown as Vec3,
  );
}

/** For shapes that only cast shadows. */
export function createCasterMaterial(
  model: TreeModel,
  leaves: Texture | null,
  textures: WorldTextures,
  uniforms: PlantUniforms,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  material.positionNode = leaves
    ? plantPosition(uniforms, false)
    : (turn(positionGeometry.mul(vec3(1, vary().w, 1)).mul(place().w) as unknown as Vec3).add(
        place().xyz,
      ) as unknown as Vec3);
  if (leaves) {
    material.colorNode = plantColor(model, leaves, textures);
    material.alphaTest = 0.5;
  }
  return material;
}

/**
 * Share of a picture's height left empty at the bottom. Without it, the foot of
 * a trunk shows above the crown in the picture below, in small mip levels.
 */
export const PORTRAIT_GAP = 0.05;

/**
 * Models drawn into the pictures that stand in for distant plants. A picture
 * reaches half a unit to the sides of the model's origin and almost one unit up.
 */
export function createPortraitMaterial(
  model: TreeModel,
  leaves: Texture,
  textures: WorldTextures,
  what: 'color' | 'normal',
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ side: DoubleSide, fog: false });
  const surface = plantColor(model, leaves, textures);
  // Square roots spread 8 bits evenly over dark greens.
  const rgb = what === 'color' ? surface.rgb.sqrt() : normalize(normalGeometry).mul(0.5).add(0.5);
  material.colorNode = vec4(rgb, surface.a);
  material.alphaTest = 0.4;
  const inside = positionWorld.sub(varying(modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xyz));
  // Stems reach into the ground, those of bushes far enough to end up in the picture below.
  material.maskNode = abs(inside.x)
    .lessThan(0.49)
    .and(inside.y.lessThan(0.99 - PORTRAIT_GAP))
    .and(inside.y.greaterThan(PORTRAIT_GAP * -0.7));
  return material;
}

export interface PortraitSheet {
  color: Texture;
  normal: Texture;
  /** Views around each plant (columns). */
  views: number;
  /** Plants (rows). */
  rows: number;
}

/** Slow changes of colour from one part of a wood to the next, about -0.5 to 0.5. For vertex shaders. */
const standTone = (textures: WorldTextures, at: Vec3): Float =>
  texture(textures.noise, at.xz.div(640)).level(float(1)).b.sub(0.5).mul(2.2).clamp(-0.5, 0.5) as unknown as Float;

/** A single upright card per plant, showing its portrait from the nearest two sides. */
export function createImpostorMaterial(
  sheet: PortraitSheet,
  textures: WorldTextures,
  uniforms: PlantUniforms,
  appears: Band,
  vanishes: Band,
  /** See `Flora.carpet`. */
  carpet = false,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0, side: DoubleSide });
  const at = place();
  /** Row of the sheet, the card's width and height in metres at scale 1, how dense the crown is. */
  const kind = attribute<'vec4'>('kind', 'vec4');
  const toViewer = normalize(uniforms.viewer.xz.sub(plantOrigin().xz)) as unknown as Vec2;
  const corner = positionGeometry; // x from -0.5 to 0.5, y from 0 to 1
  // Out of range means the card shrinks to nothing, instead of testing every pixel.
  const distance = viewDistance(uniforms);
  const shown = distance.greaterThan(appears[0]).and(distance.lessThan(vanishes[1])).toFloat();
  const width = corner.x.mul(kind.y).mul(at.w).mul(shown);
  const upright = vec3(toViewer.y.mul(width), 0, toViewer.x.mul(width).negate())
    .add(vec3(0, corner.y.mul(kind.z).mul(at.w).mul(vary().w).mul(shown), 0))
    .add(at.xyz);
  if (carpet) {
    // An upright picture is a dash from above, where a bush is as deep as it is wide.
    const above = uniforms.viewer.y.sub(plantOrigin().y).div(distance.max(1));
    const back = smoothstep(0.06, 0.6, above).mul(smoothstep(5, 3, kind.z)).mul(corner.y.sub(0.4)).mul(kind.y).mul(at.w).mul(shown).mul(0.8);
    material.positionNode = upright.sub(vec3(toViewer.x.mul(back), 0, toViewer.y.mul(back)));
  } else {
    material.positionNode = upright;
  }

  const { x: c, y: s } = vary();
  const localX = toViewer.x.mul(c).sub(toViewer.y.mul(s));
  const localZ = toViewer.x.mul(s).add(toViewer.y.mul(c));
  const view = varying(
    fract(atan(localZ, localX).div(2 * Math.PI).add(1)).mul(sheet.views),
  ) as unknown as Float;
  const row = varying(kind.x);
  const cardUv = varying(vec2(corner.x.add(0.5), corner.y)) as unknown as Vec2;
  const cell = (index: Float): Vec2 =>
    vec2(
      index.mod(sheet.views).add(cardUv.x).div(sheet.views),
      // Rendered textures start at the top, and so do the sheet's rows.
      row.add(1 - PORTRAIT_GAP).sub(cardUv.y.mul(1 - PORTRAIT_GAP)).div(sheet.rows),
    ) as unknown as Vec2;
  const first = cell(floor(view) as unknown as Float);
  const second = cell(floor(view).add(1) as unknown as Float);
  const blend = smoothstep(0.25, 0.75, fract(view));
  // Slightly sharper mip levels than the default keep crowns from blurring.
  const read = (map: Texture): Vec4 =>
    mix(texture(map, first).bias(float(-0.4)), texture(map, second).bias(float(-0.4)), blend) as unknown as Vec4;

  const picture = read(sheet.color).toVar();
  const opacity = picture.a.max(0.001);
  const root = picture.rgb.div(opacity);
  const tone = varying(vary().z);
  const local = read(sheet.normal).rgb.div(opacity).mul(2).sub(1) as unknown as Vec3;
  const cs = varying(vary().xy);
  const world = vec3(
    local.x.mul(cs.x).add(local.z.mul(cs.y)),
    local.y,
    local.z.mul(cs.x).sub(local.x.mul(cs.y)),
  ) as unknown as Vec3;
  // Close trees throw shadows on themselves and on each other. A picture can't,
  // so it is painted: dark on the side away from the sun and towards the foot,
  // where a tree stands among others.
  const facing = normalize(world.add(vec3(0, 0.001, 0))).dot(uniforms.toSun);
  const sunny = smoothstep(-0.25, 0.75, facing);
  const height = cardUv.y;
  const low = smoothstep(0.02, 0.75, height);
  // Dense crowns swallow light between their branches, and let none through.
  const dense = varying(kind.w);
  const lit = mix(mix(float(0.72), 0.42, dense), mix(float(1.08), 0.62, dense), sunny).mul(mix(float(0.5), 1.06, low));
  // Bushes stand in the open, and light reaches all of them.
  const shaded = mix(float(0.95), lit, varying(smoothstep(3, 8, kind.z)));
  // No two trees are of one green, and neither are two parts of a wood.
  const other = fract(tone.mul(7.37));
  const stand = varying(standTone(textures, plantOrigin()));
  const warmth = other.sub(0.5).mul(0.75).add(stand.mul(0.8)).clamp(-0.6, 0.6);
  const hue = vec3(warmth.mul(0.42).add(1), warmth.mul(0.1).add(1), warmth.mul(-0.4).add(1));
  // Against the sun, all that is seen of a tree is its own shadow. Leaves let light through, though.
  const against = varying(normalize(plantOrigin().sub(uniforms.viewer)).dot(uniforms.toSun));
  const bright = tone.mul(0.55).add(0.62).mul(stand.mul(0.35).add(1)).mul(smoothstep(0.3, 1, against).mul(mix(float(-0.1), -0.5, dense)).add(1));
  material.colorNode = vec4(
    root.mul(root).mul(bright).mul(hue).mul(shaded).mul(throughLeaves(uniforms, dense.mul(0.75).oneMinus() as unknown as Float)),
    // Needles are finer than the picture's pixels: without this a spruce would
    // be a veil that the bright meadow behind it shines through.
    picture.a.sub(0.2).mul(2.6).clamp(0, 1),
  );
  // Turned to the sun as well when it is behind the tree, it would shine like wet leaves.
  const turned = smoothstep(0, 0.6, against).mul(mix(float(0.3), 1, dense)).oneMinus().mul(0.5);
  material.normalNode = leafNormal(world, turned as unknown as Float, uniforms);
  material.aoNode = low.mul(0.35).add(0.6);
  // In the shadow of a mountain or not: the whole tree at once, by its crown.
  material.userData[ONLY_HILLS] = true;
  material.receivedShadowPositionNode = varying(
    plantOrigin().add(vec3(0, kind.z.mul(at.w).mul(0.7), 0)),
  ) as unknown as Vec3;
  material.maskNode = fadeMask(uniforms, appears, vanishes);
  material.alphaTest = 0.36;
  material.alphaToCoverage = true;
  return material;
}
