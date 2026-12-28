import {
  HalfFloatType,
  Matrix4,
  NodeMaterial,
  NearestFilter,
  QuadMesh,
  RGFormat,
  RenderTarget,
  Vector3,
  type Camera,
  type DepthTexture,
  type Node,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  Loop,
  abs,
  dot,
  exp,
  float,
  floor,
  fract,
  getViewPosition,
  ivec2,
  length,
  min,
  mix,
  screenCoordinate,
  texture,
  textureLoad,
  uniform,
  uv,
  vec2,
  vec4,
} from 'three/tsl';
import type { Mist, Sunlight } from './air';
import type { Air } from './looks';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Shafts are followed this far; beyond, air is the haze's business. */
const REACH = 1300;
/** Light scattered near the camera fades out over this distance, metres. */
const SHAFT_REACH = 130;
/** Side of the pixel pattern that shares out the samples along a ray. */
const PATTERN = 4;

/** Order in which a 4 x 4 block of pixels takes its samples: evenly spread. */
const bayer = (pixel: Vec2): Float => {
  const two = (p: Vec2) => fract(floor(p.x).mul(0.5).add(floor(p.y).mul(floor(p.y)).mul(0.75)));
  return two(pixel.mul(0.5) as unknown as Vec2).mul(0.25).add(two(pixel)) as unknown as Float;
};

/** Share of sunlight that mist sends in a direction, `cosine` being to the sun. */
export const forwardGlow = (cosine: Float, forward = 0.5): Float => {
  const lobe = (g: number) =>
    float((1 - g * g) / (4 * Math.PI)).div(float(1 + g * g).sub(cosine.mul(2 * g)).pow(1.5));
  return mix(lobe(0), lobe(0.6), forward) as unknown as Float;
};

/**
 * Sunlight scattered by the air between the camera and what it sees, with the
 * shadows of trees, hills and clouds in it. Drawn small. Each pixel of a 4 x 4
 * block samples its ray at other places, and averaging exactly one block takes
 * the pattern out again: no noise, so nothing flickers or needs earlier frames.
 */
export class LitAir {
  private readonly target = createTarget();
  private readonly smooth = createTarget();
  private readonly toWorld = uniform(new Matrix4());
  private readonly toView = uniform(new Matrix4());
  private readonly eye = uniform(new Vector3());
  private readonly steps = uniform(20, 'int');
  private readonly size = uniform(new Vector3(1, 1, 0));
  private readonly march = new NodeMaterial();
  private readonly average = new NodeMaterial();
  private readonly quad = new QuadMesh(this.march);

  constructor(depth: DepthTexture, sun: Sunlight, mist: Mist, air: Air) {
    const toSun = uniform(sun.toSun);
    const shafts = uniform(air.shafts);

    this.march.fragmentNode = Fn(() => {
      const view = getViewPosition(uv(), texture(depth, uv()).r, this.toView).toVar();
      const distance = length(view).toVar();
      const direction = this.toWorld.mul(vec4(view.div(distance), 0)).xyz.toVar();
      const reach = min(distance, REACH).toVar();
      const jitter = bayer(screenCoordinate.xy as unknown as Vec2).add(0.5 / PATTERN ** 2).toVar();
      const count = float(this.steps).toVar();
      const light = float(0).toVar();
      const depthSoFar = float(0).toVar();
      Loop({ start: 0, end: this.steps, type: 'int' }, ({ i }: { i: Node<'int'> }) => {
        // Steps grow with distance: shafts between nearby trees are thin.
        const at = float(i).add(jitter).div(count).toVar();
        const t = at.mul(at).mul(reach).toVar();
        const step = at.mul(2).mul(reach).div(count).toVar();
        const position = this.eye.add(direction.mul(t)).toVar();
        const thick = mist.at(position.y as unknown as Float).toVar();
        depthSoFar.addAssign(thick.mul(step));
        const scattered = thick.mul(exp(depthSoFar.negate())).add(shafts.mul(exp(t.div(-SHAFT_REACH))));
        light.addAssign(sun.reaching(position as unknown as Vec3).mul(scattered).mul(step));
      });
      const glow = forwardGlow(dot(direction, toSun) as unknown as Float, air.forward);
      return vec4(light.mul(glow), distance, 0, 1);
    })();

    this.average.fragmentNode = Fn(() => {
      const here = ivec2(screenCoordinate.xy).toVar();
      const centre = textureLoad(this.target.texture, here).y.toVar();
      const sum = float(0).toVar();
      const weight = float(0).toVar();
      const last = ivec2(this.size.xy).sub(1);
      for (let y = 0; y < PATTERN; y++) {
        for (let x = 0; x < PATTERN; x++) {
          const at = here.add(ivec2(x - 2, y - 2)).toVec2().clamp(vec2(0), last.toVec2()).toIVec2();
          const sample = textureLoad(this.target.texture, at);
          // Only what is about as far away: light must not leak round a tree trunk.
          const w = float(1).div(abs(sample.y.sub(centre)).div(centre).mul(24).add(1)).toVar();
          sum.addAssign(sample.x.mul(w));
          weight.addAssign(w);
        }
      }
      return vec4(sum.div(weight), centre, 0, 1);
    })();
  }

  /** Scattered light at a pixel of the full picture, `distance` metres deep. */
  at(where: Vec2, distance: Float): Float {
    const pixel = where.mul(this.size.xy).sub(0.5).toVar();
    const corner = floor(pixel).toVar();
    const f = pixel.sub(corner).toVar();
    const sum = float(0).toVar();
    const weight = float(0).toVar();
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const sample = texture(this.smooth.texture, corner.add(vec2(x + 0.5, y + 0.5)).div(this.size.xy));
      const near = (x ? f.x : f.x.oneMinus()).mul(y ? f.y : f.y.oneMinus());
      const w = near.add(0.02).div(abs(sample.y.sub(distance)).div(distance).mul(24).add(1)).toVar();
      sum.addAssign(sample.x.mul(w));
      weight.addAssign(w);
    }
    return sum.div(weight) as unknown as Float;
  }

  /** Call right after the picture was drawn, with the renderer free to use. */
  render(renderer: WebGPURenderer, camera: Camera, width: number, height: number, steps: number): void {
    if (this.target.width !== width || this.target.height !== height) {
      this.target.setSize(width, height);
      this.smooth.setSize(width, height);
      this.size.value.set(width, height, 0);
    }
    this.steps.value = steps;
    this.toWorld.value.copy(camera.matrixWorld);
    this.toView.value.copy(camera.projectionMatrixInverse);
    this.eye.value.setFromMatrixPosition(camera.matrixWorld);
    for (const [material, target] of [[this.march, this.target], [this.average, this.smooth]] as const) {
      this.quad.material = material;
      renderer.setRenderTarget(target);
      this.quad.render(renderer);
    }
  }

  dispose(): void {
    this.target.dispose();
    this.smooth.dispose();
    this.march.dispose();
    this.average.dispose();
  }
}

/** Red is light, green the distance it was gathered over. */
function createTarget(): RenderTarget {
  return new RenderTarget(1, 1, {
    type: HalfFloatType,
    format: RGFormat,
    depthBuffer: false,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
  });
}
