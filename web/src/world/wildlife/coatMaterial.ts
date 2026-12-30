import {
  CustomBlending, DoubleSide, InterpolationSamplingMode, InterpolationSamplingType, LessDepth, MeshBasicNodeMaterial, MeshStandardNodeMaterial, SrcColorFactor, Vector3, ZeroFactor, type Node,
} from 'three/webgpu';
import {
  Fn, abs, attribute, buffer, cameraFar, cameraNear, cameraPosition, cameraProjectionMatrixInverse, cameraWorldMatrix, color, cos, dot, float, int, max, mix, modelWorldMatrix, normalGeometry, normalize, positionGeometry, positionWorld, screenUV, sin,
  smoothstep, texture, uniform, varying, vec2, vec3, vec4, viewZToPerspectiveDepth, viewZToReversedPerspectiveDepth,
} from 'three/tsl';
import type { Coat } from '../biomes/biome';
import { shade, toView } from '../materials';
import type { WorldTextures } from '../textures';
import { BONES } from './pose';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;
type Vec4 = Node<'vec4'>;

/** What a shadow has to know of the light; `Sky.sunlight` has it. */
export interface Sunshine {
  toSun: Vector3;
  strength: number;
  reaching(at: Vec3): Float;
  /** Whether `reaching` can be asked yet: it reads shadow maps, which a new sun has only once it was drawn. */
  ready(): boolean;
}

/**
 * All kangaroos that are drawn, as numbers for the shader. For each: place and size;
 * cosine and sine of its heading and of the slope it stands on; how far its head is
 * turned, about which place, its tone, and how steeply the ground rises to its left;
 * then its bones, see `writeBones`.
 */
export const BEFORE_BONES = 3;
export const PER_ROO = BEFORE_BONES + BONES.length;

export class Herd {
  readonly data: Float32Array<ArrayBuffer>;
  readonly node;

  constructor(readonly most: number) {
    this.data = new Float32Array(most * PER_ROO * 4);
    this.node = buffer(this.data as never, 'vec4', most * PER_ROO);
  }

  /** Where the bones of one begin. */
  bonesOf = (slot: number): number => (slot * PER_ROO + BEFORE_BONES) * 4;

  place(slot: number, x: number, y: number, z: number, size: number, heading: number, slope: number, look: number, neckZ: number, tone: number, across: number): void {
    this.data.set([x, y, z, size, Math.cos(heading), Math.sin(heading), Math.cos(slope), Math.sin(slope), look, neckZ, tone, across], slot * PER_ROO * 4);
  }

  /** Makes one smaller than it is. */
  shrink(slot: number, share: number): void {
    this.data[slot * PER_ROO * 4 + 3]! *= share;
  }
}

/** A point of the skin and its normal, moved by the bones and put where the animal is; and the ground there. */
function posed(herd: Herd): { position: Vec3; normal: Vec3; tone: Float; foot: Vec3; upright: Vec3 } {
  const first = int(attribute<'float'>('slot', 'float')).mul(PER_ROO).toVar();
  const row = (i: Node<'int'>) => (herd.node as unknown as { element(i: Node): Vec4 }).element(i);
  const at = row(first).toVar();
  const way = row(first.add(1)).toVar();
  const head = row(first.add(2)).toVar();
  const bones = attribute<'vec3'>('bones', 'vec3');
  const weights = attribute<'vec3'>('weights', 'vec3');
  const bone = (which: Float, weight: Float) => row(first.add(BEFORE_BONES).add(int(which))).mul(weight);
  // The mean of what the bones do: their turns and shifts all lie in one plane.
  const move = bone(bones.x, weights.x).add(bone(bones.y, weights.y)).add(bone(bones.z, weights.z)).toVar() as unknown as Vec4;
  /** z and y, turned. */
  const turned = (v: Vec2, by: Vec2): Vec2 => vec2(v.x.mul(by.x).sub(v.y.mul(by.y)), v.x.mul(by.y).add(v.y.mul(by.x))) as unknown as Vec2;
  const flat = turned(positionGeometry.zy as unknown as Vec2, move.xy).add(move.zw) as unknown as Vec2;
  const flatNormal = turned(normalGeometry.zy as unknown as Vec2, move.xy);
  // Then the head looks round, about the upright through the root of the neck.
  const angle = head.x.mul(attribute<'vec4'>('fur', 'vec4').w).toVar();
  const [c, s] = [cos(angle), sin(angle)];
  const look = (x: Float, z: Float): Vec2 => vec2(x.mul(c).add(z.mul(s)), z.mul(c).sub(x.mul(s))) as unknown as Vec2;
  const p = look(positionGeometry.x, flat.x.sub(head.y) as unknown as Float).toVar();
  const n = look(normalGeometry.x, flatNormal.x).toVar();
  const inWorld = (x: Float, zy: Vec2): Vec3 => {
    const sloped = turned(zy, way.zw as unknown as Vec2);
    return vec3(sloped.x.mul(way.y).sub(x.mul(way.x)), sloped.y, sloped.x.mul(way.x).add(x.mul(way.y)).negate()) as unknown as Vec3;
  };
  return {
    position: inWorld(p.x, vec2(p.y.add(head.y), flat.y) as unknown as Vec2).mul(at.w).add(at.xyz) as unknown as Vec3,
    normal: inWorld(n.x, vec2(n.y, flatNormal.y) as unknown as Vec2),
    tone: head.z as unknown as Float,
    foot: at.xyz as unknown as Vec3,
    upright: normalize(inWorld(head.w.negate() as unknown as Float, vec2(0, 1) as unknown as Vec2)) as unknown as Vec3,
  };
}

/** Short dense fur: soft colours that run into each other, hairs along the body, and light caught at the outline. */
export function createCoatMaterial(coat: Coat, herd: Herd, textures: WorldTextures): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const { position, normal, tone } = posed(herd);
  material.positionNode = position;
  const along = normalize(varying(normal)) as unknown as Vec3;
  const marks = varying(attribute<'vec4'>('coat', 'vec4'));
  const fur = varying(attribute<'vec4'>('fur', 'vec4'));
  const own = varying(tone);
  const at = varying(positionGeometry);
  // Hair lies along the body; from the side, its rows are thin and long.
  const hairs = texture(textures.noise, vec2(at.z.mul(5.5).sub(at.y.mul(3)), at.y.mul(17).add(at.x.mul(13)).add(at.z.mul(3))));
  const tufts = texture(textures.noise, vec2(at.z.mul(1.7).add(own.mul(7)), at.y.mul(2.3).add(at.x.mul(1.9))));
  material.colorNode = Fn(() => {
    const uneven = tufts.g.sub(0.5);
    const back = mix(color(coat.back[0]), color(coat.back[1]), smoothstep(0.45, 0.75, own));
    // Darker down the spine than on the flanks.
    const spine = smoothstep(0.3, 1, along.y).mul(smoothstep(0, 0.09, abs(at.x)).oneMinus());
    const result = back.mul(own.mul(5.3).fract().mul(0.24).add(0.88)).mul(spine.mul(-0.16).add(1.04)).toVar();
    if (coat.patches !== undefined) {
      // White where the noise says so, with firm edges; no two alike.
      const patch = texture(textures.noise, vec2(at.z.mul(0.16).add(own.mul(17)), at.y.mul(0.13).add(at.x.mul(0.09)).add(own.mul(5)))).a;
      result.assign(mix(result, color(coat.patches), smoothstep(0.52, 0.55, patch)));
    }
    if (coat.fleece) {
      // Locks of wool, dark between them.
      const lock = texture(textures.noise, vec2(at.z.mul(1.5).add(own), at.y.mul(1.5).add(at.x.mul(1.1)))).b;
      result.mulAssign(shade(lock, 0.7));
    }
    result.assign(mix(result, color(coat.tail), fur.y));
    result.assign(mix(result, color(coat.belly), smoothstep(0, 1, marks.x.add(uneven.mul(0.3)))));
    result.assign(mix(result, color(coat.face), marks.w.mul(0.75)));
    result.assign(mix(result, color(coat.cheek), marks.z.mul(0.9)));
    result.assign(mix(result, color(coat.dark), marks.y));
    const hairy = fur.z.oneMinus().mul(fur.y.mul(-0.6).add(1));
    result.mulAssign(shade(hairs.g, float(0.34).mul(hairy)).mul(shade(tufts.b, float(0.16).mul(hairy))));
    // Hairs that stick out past the outline are lit from every side.
    const facing = abs(dot(along, normalize(cameraPosition.sub(positionWorld))));
    const rim = smoothstep(0, 0.55, facing).oneMinus().mul(hairy);
    return result.mul(rim.mul(0.55).add(1)).mul(mix(float(1), 0.3, fur.z));
  })();
  const lean = vec3(hairs.r.sub(0.5), hairs.g.sub(0.5), hairs.b.sub(0.5)).mul(0.55).mul(fur.z.oneMinus());
  material.normalNode = toView(normalize(along.add(lean)) as unknown as Vec3);
  material.roughnessNode = mix(float(0.96), 0.22, fur.z);
  material.aoNode = fur.x;
  return material;
}

/** What is left of the light where the sun doesn't get, for a sun straight above. */
const SHADE = [0.1, 0.13, 0.19] as const;
/** Above the ground, so that its own unevenness doesn't show through, metres. */
const LIFTED = 0.03;
/** A shadow gets no longer than under a sun this high (its sine). */
const LOWEST_SUN = 0.12;

/**
 * Their shadows: the same shape, pressed flat onto the ground along the sun's rays. The
 * sun's own maps are too coarse for legs and tails out where kangaroos stand, and those
 * for things further away are redrawn too seldom for anything that moves.
 */
export function createShadowMaterial(herd: Herd, { toSun, strength, reaching }: Sunshine): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({ transparent: true, fog: false, side: DoubleSide, blending: CustomBlending, blendSrc: ZeroFactor, blendDst: SrcColorFactor });
  // Layers of a body lie in one plane there: the first one drawn keeps out the others.
  material.depthWrite = true;
  material.depthFunc = LessDepth;
  const { position, foot, upright } = posed(herd);
  const ray = uniform(new Vector3(toSun.x, Math.max(toSun.y, LOWEST_SUN), toSun.z).normalize());
  const above = max(dot(position.sub(foot), upright), 0);
  material.positionNode = position.sub(ray.mul(above.div(max(dot(ray, upright), 0.08)))).add(vec3(0, LIFTED, 0));
  // Exactly the same depth for all layers, or some would get through and darken twice: that of the ground itself in this pixel.
  const still = (v: Vec3) => varying(v).setInterpolation(InterpolationSamplingType.FLAT, InterpolationSamplingMode.EITHER) as unknown as Vec3;
  const [ground, up] = [still(modelWorldMatrix.mul(vec4(foot.add(vec3(0, LIFTED, 0)), 1)).xyz as unknown as Vec3), still(upright)];
  material.depthNode = Fn((builder: { renderer: { reversedDepthBuffer: boolean } }) => {
    const seen = cameraProjectionMatrixInverse.mul(vec4(screenUV.x.mul(2).sub(1), screenUV.y.oneMinus().mul(2).sub(1), 1, 1)).toVar();
    // One metre deep, so that the way along it is the depth.
    const view = seen.xyz.div(seen.z.negate()).toVar();
    const way = cameraWorldMatrix.mul(vec4(view, 0)).xyz;
    const deep = dot(ground.sub(cameraPosition), up).div(dot(way, up));
    // Which way round depths run is up to the graphics card. The wrong way, shadows would lie over whatever is in front of them.
    const toDepth = builder.renderer.reversedDepthBuffer ? viewZToReversedPerspectiveDepth : viewZToPerspectiveDepth;
    return toDepth(deep.negate() as never, cameraNear, cameraFar);
  })();
  const sunny = strength * Math.max(toSun.y, 0.05);
  const left = SHADE.map((ambient) => ambient / (ambient + sunny / 5)) as [number, number, number];
  // Where the sun is gone already, nothing is taken away. To be drawn only when the sun is ready.
  material.colorNode = Fn(() => mix(vec3(1), vec3(...left), reaching(positionWorld as unknown as Vec3)))();
  return material;
}
