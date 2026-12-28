import {
  ClampToEdgeWrapping,
  Color,
  Data3DTexture,
  DataUtils,
  DepthTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Matrix4,
  NoToneMapping,
  NodeMaterial,
  QuadMesh,
  RenderTarget,
  Vector2,
  type Camera,
  type Node,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  dot,
  float,
  getViewPosition,
  hash,
  length,
  log2,
  max,
  screenCoordinate,
  smoothstep,
  texture,
  texture3D,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Mist, Sunlight } from './air';
import { BRIGHTEST, DARKEST, developTable, GREY, TABLE_SIZE } from './grade';
import type { Film, Look } from './looks';
import type { Tier } from './quality';
import type { ValleyClouds } from './clouds';
import { LitAir } from './volumetrics';

/** How soon bright haze is held back: at most 1 / GLARE of light, in film units. */
const GLARE = 2.4;

/**
 * Takes the picture: draws the scene as linear light, adds the light
 * scattered by the air, and develops the result for the display. It replaces
 * the renderer's own tone mapping and sRGB encoding, which would otherwise
 * need the same intermediate picture, so grading as such is nearly free.
 */
export class Picture {
  private readonly target: RenderTarget;
  private readonly air: LitAir | null;
  private readonly clouds: ValleyClouds | null;
  private readonly table: Data3DTexture;
  private readonly full = new NodeMaterial();
  private readonly plain = new NodeMaterial();
  private readonly quad = new QuadMesh(this.plain);
  private readonly toView = uniform(new Matrix4());
  private readonly aspect = uniform(1);
  private readonly frame = uniform(0);
  private readonly size = new Vector2();
  private compiled = false;

  constructor(
    private readonly renderer: WebGPURenderer,
    look: Look,
    private readonly sun: Sunlight,
    mist: Mist,
    /** What lies between the mountains, if anything. */
    cloudsFor: (depth: DepthTexture) => ValleyClouds | null = () => null,
  ) {
    const depth = new DepthTexture(1, 1, FloatType);
    this.target = new RenderTarget(1, 1, {
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthTexture: depth,
      samples: 4,
    });
    this.clouds = cloudsFor(depth);
    this.table = createTable(look.film);
    this.air = look.air.mist > 0 || look.air.shafts > 0 ? new LitAir(depth, sun, mist, look.air) : null;

    const { color, strength } = sun;
    const sunlight = uniform(new Color(color.r, color.g, color.b).multiplyScalar(strength));
    const exposure = uniform(look.exposure);
    const glare = uniform(GLARE * strength * look.exposure);
    const vignette = uniform(look.vignette);
    const grain = uniform(look.grain);

    const developed = (withAir: boolean) =>
      Fn(() => {
        const light = texture(this.target.texture, uv()).rgb.toVar();
        const view = getViewPosition(uv(), texture(depth, uv()).r, this.toView);
        if (this.clouds) light.assign(this.clouds.before(light as never, uv() as never, view as never));
        if (withAir) {
          const air = this.air!.at(uv() as never, length(view) as never);
          // An eye adapts when it looks into bright haze; here, the haze gives way instead.
          light.addAssign(sunlight.mul(air.div(air.mul(glare).add(1))));
        }
        // A lens lets less light through towards the corners.
        const off = uv().sub(0.5).mul(vec2(this.aspect.min(1.8), 1));
        const corner = smoothstep(0.08, 1.05, dot(off, off).mul(1.25));
        light.mulAssign(exposure.mul(vignette.mul(corner).oneMinus()));

        const stops = log2(max(light, 1e-9).div(GREY));
        const at = stops.sub(DARKEST).div(BRIGHTEST - DARKEST).clamp(0, 1);
        // From the middle of the first entry to the middle of the last one.
        const film = texture3D(this.table, at.mul((TABLE_SIZE - 1) / TABLE_SIZE).add(0.5 / TABLE_SIZE)).rgb;

        // Fine grain, strongest in the middle tones. Its floor hides 8-bit steps in the sky.
        const pixel = screenCoordinate.xy.floor();
        const seed = pixel.x.add(pixel.y.mul(4099)).add(this.frame.mul(16_411));
        const noise = hash(seed).add(hash(seed.add(7919))).sub(1);
        const tone = dot(film, vec3(0.2126, 0.7152, 0.0722));
        const amount = grain.mul(tone.mul(tone.oneMinus()).mul(4)).add(0.5).div(255);
        return vec4(film.add(noise.mul(amount)), float(1));
      })() as unknown as Node<'vec4'>;
    this.plain.fragmentNode = developed(false);
    if (this.air) this.full.fragmentNode = developed(true);
  }

  /** Compiles what the scene needs in the background. Drawing it then doesn't stall. */
  async prepare(scene: Scene, camera: Camera, tier: Tier): Promise<void> {
    const { renderer, target } = this;
    this.fit(tier);
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    const compiled = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(previous);
    await compiled;
  }

  /** Matches the picture to the canvas. */
  private fit(tier: Tier): { width: number; height: number } {
    const { renderer, target } = this;
    renderer.getDrawingBufferSize(this.size);
    const width = Math.max(1, Math.round(this.size.x * tier.scale));
    const height = Math.max(1, Math.round(this.size.y * tier.scale));
    if (target.width !== width || target.height !== height) target.setSize(width, height);
    return { width, height };
  }

  take(scene: Scene, camera: Camera, tier: Tier): void {
    const { renderer, target } = this;
    const { width, height } = this.fit(tier);

    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);

    this.clouds?.render(renderer, camera, width, height);
    const lit = this.air !== null && tier.airSteps > 0 && this.sun.ready();
    if (lit) {
      const w = Math.ceil(width / tier.airPixels);
      const h = Math.ceil(height / tier.airPixels);
      this.air!.render(renderer, camera, w, h, tier.airSteps);
    }

    this.toView.value.copy(camera.projectionMatrixInverse);
    this.aspect.value = width / height;
    this.frame.value = (this.frame.value + 1) % 64;
    // The table's colours are the display's already.
    const { toneMapping, outputColorSpace } = renderer;
    renderer.toneMapping = NoToneMapping;
    renderer.outputColorSpace = LinearSRGBColorSpace;
    renderer.setRenderTarget(previous);
    // Drawn once at the start even if unused, so that stepping down later doesn't stall.
    if (!lit || !this.compiled) this.develop(this.plain);
    if (lit) {
      this.develop(this.full);
      this.compiled = true;
    }
    renderer.toneMapping = toneMapping;
    renderer.outputColorSpace = outputColorSpace;
  }

  private develop(material: NodeMaterial): void {
    this.quad.material = material;
    this.quad.render(this.renderer);
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.air?.dispose();
    this.clouds?.dispose();
    this.table.dispose();
    this.full.dispose();
    this.plain.dispose();
  }
}

function createTable(film: Film): Data3DTexture {
  const data = Uint16Array.from(developTable(film), (v) => DataUtils.toHalfFloat(v));
  const table = new Data3DTexture(data, TABLE_SIZE, TABLE_SIZE, TABLE_SIZE);
  table.type = HalfFloatType;
  table.minFilter = table.magFilter = LinearFilter;
  table.wrapS = table.wrapT = table.wrapR = ClampToEdgeWrapping;
  table.needsUpdate = true;
  return table;
}
