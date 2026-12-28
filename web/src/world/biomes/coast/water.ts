import type { Node } from 'three/webgpu';
import { cameraPosition, color, exp, float, mix, normalize, positionWorld, smoothstep, sqrt, texture, vec3 } from 'three/tsl';
import { shade } from '../../materials';
import type { WorldTextures } from '../../textures';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Share of red, green and blue light that a metre of this sea swallows, on a natural scale. */
const SWALLOWS = [0.33, 0.048, 0.03] as const;
/** What the water itself throws back where there is no bottom to be seen. */
const DEEP = [0.002, 0.036, 0.1] as const;

/** White sand, wet or dry: the beach and the bottom of the bays are one. */
export const SAND = 0xf3ece0;

/**
 * What something under water looks like from above it: light loses its red on the
 * way down and up again, and then its green. That alone makes white sand turquoise
 * in the shallows and the open sea navy. `depth` in metres, below 0 above water.
 */
export function throughWater(dry: Vec3, depth: Float): Vec3 {
  const up = normalize(cameraPosition.sub(positionWorld)).y;
  // Seen at a flat angle, rays bend down into the water.
  const slant = sqrt(float(1).sub(up.mul(up).oneMinus().div(1.77)));
  const way = depth.max(0).mul(slant.reciprocal().add(1.12));
  const left = exp(vec3(...SWALLOWS).mul(way.negate()));
  return mix(vec3(...DEEP), dry, left) as unknown as Vec3;
}

/** The sea floor: white sand, with meadows of seagrass on it, and weed on the rocks. `rocky` as in the terrain's `cover`. */
export function seaFloor(textures: WorldTextures, at: Vec2, depth: Float, rocky: Float): Vec3 {
  const broad = texture(textures.noise, at.div(610).add(0.21));
  const patch = texture(textures.noise, at.div(173).add(0.7));
  const ragged = texture(textures.noise, at.div(37));
  const lumps = patch.b.mul(0.5).add(broad.b.mul(0.32)).add(ragged.g.mul(0.18));
  const meadow = smoothstep(0.61, 0.66, lumps).mul(smoothstep(2.2, 5, depth));
  const weed = smoothstep(0.35, 0.6, rocky.add(ragged.b.sub(0.5).mul(0.7))).mul(smoothstep(0.25, 1.6, depth));
  const grown = color(0x2b3a26).mul(shade(ragged.r, 0.7));
  return mix(color(SAND).mul(shade(patch.g, 0.12)), grown, meadow.mul(0.85).max(weed.mul(0.88))) as unknown as Vec3;
}
