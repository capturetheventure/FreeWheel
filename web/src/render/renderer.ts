import {
  ACESFilmicToneMapping,
  PCFShadowMap,
  SRGBColorSpace,
  WebGPURenderer,
} from 'three/webgpu';

/**
 * Upper limit on rendered pixels. A Retina display would otherwise ask for
 * four times 1080p, more than an integrated GPU can shade at 60 fps.
 */
const MAX_PIXELS = 2560 * 1440;

export type Backend = 'WebGPU' | 'WebGL 2';

export interface RenderSurface {
  renderer: WebGPURenderer;
  backend: Backend;
  /** Matches the canvas to its CSS size. Returns that size. */
  resize(): { width: number; height: number };
  /**
   * Calls back once the graphics are gone for good: the browser restarted its graphics
   * process, the driver was reset, or the computer woke up without them. At once if that
   * has happened already.
   */
  onLost(tell: () => void): void;
}

/** `forceWebGL` skips WebGPU, for testing the fallback. */
export async function createRenderSurface(
  canvas: HTMLCanvasElement,
  forceWebGL: boolean,
): Promise<RenderSurface> {
  const renderer = new WebGPURenderer({
    canvas,
    antialias: true,
    forceWebGL,
    // Spreads depth precision evenly. Without it a road a kilometre away
    // flickers through the ground 35 cm below it.
    reversedDepthBuffer: true,
  });
  // Lighting is computed in linear light on half-float buffers; tone mapping
  // and sRGB encoding happen once, on the way to the canvas.
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  let lost = false;
  let tellLost = () => {};
  const stopDrawing = renderer.onDeviceLost;
  renderer.onDeviceLost = (info) => {
    stopDrawing.call(renderer, info);
    lost = true;
    tellLost();
  };
  // The backend is chosen here, and the sky needs it to exist before frame one.
  await renderer.init();

  const isWebGPU = 'isWebGPUBackend' in renderer.backend;
  return {
    renderer,
    backend: isWebGPU ? 'WebGPU' : 'WebGL 2',
    resize() {
      const width = Math.max(canvas.clientWidth, 1);
      const height = Math.max(canvas.clientHeight, 1);
      const limit = Math.sqrt(MAX_PIXELS / (width * height));
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2, limit));
      renderer.setSize(width, height, false);
      return { width, height };
    },
    onLost(tell) {
      tellLost = tell;
      if (lost) tell();
    },
  };
}
