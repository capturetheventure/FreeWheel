import type { WebGPURenderer } from 'three/webgpu';
import { expect, it, vi } from 'vitest';
import { createRenderSurface } from './renderer';

vi.mock('three/webgpu', () => ({
  ACESFilmicToneMapping: 0,
  PCFShadowMap: 0,
  SRGBColorSpace: '',
  WebGPURenderer: class {
    shadowMap = {};
    backend = {};
    stopped = false;
    async init() {}
    onDeviceLost() {
      this.stopped = true;
    }
  },
}));

const lose = (renderer: WebGPURenderer) =>
  renderer.onDeviceLost({ api: 'WebGL', message: '', reason: null, originalEvent: null! });

it('tells that the graphics are gone, also if nobody was listening yet', async () => {
  for (const early of [false, true]) {
    const { renderer, onLost } = await createRenderSurface(null!, false);
    const tell = vi.fn();
    if (early) lose(renderer);
    onLost(tell);
    expect(tell).toHaveBeenCalledTimes(early ? 1 : 0);
    if (!early) lose(renderer);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(renderer).toHaveProperty('stopped', true); // three's own part still happens
  }
});
