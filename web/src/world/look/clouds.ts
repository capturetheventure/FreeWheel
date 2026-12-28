import {
  HalfFloatType,
  Matrix4,
  NearestFilter,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  Vector3,
  type Camera,
  type DepthTexture,
  type Node,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  abs,
  exp,
  float,
  floor,
  getViewPosition,
  length,
  log2,
  max,
  min,
  mix,
  select,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Route } from '../../route/route';
import { lowestPoint } from './air';
import type { CloudBank } from './looks';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Clouds are shown from this far on, so that nobody ever rides blind. */
const BANK_FROM = 420;
const BANK_CLEAR = 1300;
const BANK_FAR = 8000;
const BANK_STEPS = 10;
/** Metres looked into it at most: along the layer, a ray would never end. */
const BANK_DEEP = 2600;
/** Seen from well below, it would only be a grey lid on the valley: what is left of it there. */
const BANK_FROM_BELOW = 0.12;
/** Angle between two pixels of cloud, about, and how the noise is laid out. */
const PIXEL = 0.0022;
const BROAD = 3900;
const BILLOWS = 870;
const NOISE_TEXELS = 256;

/**
 * The clouds between the eye and something `distance` away in a `direction`:
 * how much they hide of it (x), how much light it gets there (y, 0 to 1) and
 * how far away (z).
 */
function cloudBank(route: Route, bank: CloudBank, noise: Texture) {
  const floor = lowestPoint(route);
  const bottom = floor + bank.from;
  const thick = bank.to - bank.from;
  return Fn(([eye, direction, distance]: [Node<'vec3'>, Node<'vec3'>, Float]) => {
    const steep = select(direction.y.abs().lessThan(1e-4), float(1e-4), direction.y).toVar();
    const a = float(bottom).sub(eye.y).div(steep).toVar();
    const b = float(bottom + thick).sub(eye.y).div(steep).toVar();
    const enter = max(min(a, b), BANK_FROM).toVar();
    const leave = min(max(a, b), min(distance, enter.add(BANK_DEEP).min(BANK_FAR))).toVar();
    const hidden = float(0).toVar();
    const height = float(0.5).toVar();
    If(leave.greaterThan(enter), () => {
      const stride = leave.sub(enter).div(BANK_STEPS).toVar();
      const depth = float(0).toVar();
      const middle = eye.add(direction.mul(enter.add(leave).mul(0.5)));
      // A flat look along the layer passes many billows from one pixel to the next.
      const passed = enter.add(leave).mul(0.5 * PIXEL).div(steep.abs().max(0.02)).toVar();
      const detail = (metres: number) =>
        max(log2(max(passed.mul(NOISE_TEXELS / metres), 1)), 1) as unknown as Float;
      const fine = detail(BILLOWS).toVar();
      const broad = texture(noise, middle.xz.div(BROAD)).level(detail(BROAD)).b.toVar();
      const heights = float(0).toVar();
      Loop(BANK_STEPS, ({ i }) => {
        const t = enter.add(float(i).add(0.5).mul(stride)).toVar();
        const p = eye.add(direction.mul(t)).toVar();
        const h = p.y.sub(bottom).div(thick).clamp(0, 1).toVar();
        const lean = h.mul(130);
        const billows = texture(noise, p.xz.add(vec2(lean, lean.mul(0.6))).div(BILLOWS)).level(fine).g;
        // Flat below, heaped up above.
        const shape = broad.mul(0.55).add(billows.mul(0.45)).sub(h.sub(0.25).abs().mul(0.3));
        const density = smoothstep(0.62 - 0.6 * bank.cover, 0.82 - 0.6 * bank.cover, shape)
          .mul(smoothstep(0, 0.12, h))
          .mul(smoothstep(BANK_FROM, BANK_CLEAR, t))
          .mul(stride)
          .toVar();
        depth.addAssign(density);
        heights.addAssign(density.mul(h.mul(0.6).add(billows.sub(0.5).mul(1.5)).add(0.25).clamp(0, 1)));
      });
      const below = mix(BANK_FROM_BELOW, 1, smoothstep(-200, -30, eye.y.sub(bottom)));
      hidden.assign(exp(depth.mul(-bank.density)).oneMinus().mul(below));
      height.assign(mix(0.5, heights.div(max(depth, 1e-4)), depth.greaterThan(1e-4).toFloat()));
    });
    return vec3(hidden, height, enter.add(leave).mul(0.5));
  });
}

/** Of the picture per pixel of cloud, along each side. Clouds have no sharp edges. */
const PIXELS = 3;

/**
 * Clouds between the mountains. Drawn small and once per pixel, after the
 * scene, whose depth says how much of them is in front of things.
 */
export class ValleyClouds {
  private readonly target = new RenderTarget(1, 1, {
    type: HalfFloatType,
    depthBuffer: false,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
  });
  private readonly material = new NodeMaterial();
  private readonly quad = new QuadMesh(this.material);
  private readonly toWorld = uniform(new Matrix4());
  private readonly toView = uniform(new Matrix4());
  private readonly eye = uniform(new Vector3());
  private readonly size = uniform(new Vector3(1, 1, 0));

  constructor(
    depth: DepthTexture,
    route: Route,
    bank: CloudBank,
    noise: Texture,
    /** Colour of cloud seen along a ray: how much light it gets, and how far away it is. */
    private readonly colour: (ray: Vec3, light: Float, distance: Float) => Vec3,
  ) {
    const between = cloudBank(route, bank, noise);
    this.material.fragmentNode = Fn(() => {
      const view = getViewPosition(uv(), texture(depth, uv()).r, this.toView).toVar();
      const distance = length(view).toVar();
      const cloud = between(this.eye, this.rayOf(view.div(distance) as unknown as Vec3), distance as unknown as Float);
      return vec4(cloud, distance);
    })();
  }

  private rayOf(view: Vec3): Vec3 {
    return this.toWorld.mul(vec4(view, 0)).xyz.toVar() as unknown as Vec3;
  }

  /** What is seen at a pixel of the full picture, with the clouds in front of it. */
  before(seen: Vec3, where: Vec2, view: Vec3): Vec3 {
    return Fn(() => {
      const distance = length(view).toVar();
      const pixel = where.mul(this.size.xy).sub(0.5).toVar();
      const corner = floor(pixel).toVar();
      const f = pixel.sub(corner).toVar();
      const sum = vec3(0).toVar();
      const weight = float(0).toVar();
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const sample = texture(this.target.texture, corner.add(vec2(x + 0.5, y + 0.5)).div(this.size.xy)).toVar();
        const near = (x ? f.x : f.x.oneMinus()).mul(y ? f.y : f.y.oneMinus());
        // Only what is about as far away: clouds must not leak onto a tree before them.
        const w = near.add(0.02).div(abs(sample.w.sub(distance)).div(distance).mul(24).add(1)).toVar();
        sum.addAssign(sample.xyz.mul(w));
        weight.addAssign(w);
      }
      const cloud = sum.div(weight).toVar();
      const result = vec3(seen).toVar();
      If(cloud.x.greaterThan(0.002), () => {
        const ray = this.rayOf(view.div(distance) as unknown as Vec3);
        result.assign(mix(result, this.colour(ray, cloud.y as unknown as Float, cloud.z as unknown as Float), cloud.x));
      });
      return result;
    })() as unknown as Vec3;
  }

  /** Call right after the picture was drawn, with the renderer free to use. */
  render(renderer: WebGPURenderer, camera: Camera, width: number, height: number): void {
    const w = Math.ceil(width / PIXELS);
    const h = Math.ceil(height / PIXELS);
    if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h);
      this.size.value.set(w, h, 0);
    }
    this.toWorld.value.copy(camera.matrixWorld);
    this.toView.value.copy(camera.projectionMatrixInverse);
    this.eye.value.setFromMatrixPosition(camera.matrixWorld);
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.target.dispose();
    this.material.dispose();
  }
}
