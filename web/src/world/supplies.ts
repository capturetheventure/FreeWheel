import type { DataTexture } from 'three/webgpu';
import { ASSETS, loadAssets } from './assets';
import { inSlices, type Pause } from './slices';
import { createLeafTexture, createTextures, FOLIAGES, TEXTURE_COUNT, type Foliage, type WorldTextures } from './textures';

/**
 * What every world is made of, whatever its route and landscape: textures. They
 * take longer to make than the rest of a world, so they are made once and shared
 * by all worlds that follow. Plants are not among them, see `plants/stock.ts`.
 */
export interface Supplies {
  textures: WorldTextures;
  leaves: Record<Foliage, DataTexture>;
  /** To be called when photographs have replaced the leaves. */
  leavesChanged: Set<() => void>;
}

export async function createSupplies(
  pause: Pause,
  onProgress: (share: number) => void = () => {},
): Promise<Supplies> {
  let count = 0;
  const made = () => onProgress(++count / (TEXTURE_COUNT + FOLIAGES.length));
  const textures = await inSlices(createTextures(made), pause);
  const leaves = {} as Record<Foliage, DataTexture>;
  for (const foliage of FOLIAGES) {
    leaves[foliage] = await inSlices(createLeafTexture(foliage), pause);
    made();
  }
  const leavesChanged = new Set<() => void>();
  // They are never disposed of, so there is nothing to cancel.
  void loadAssets(
    { ...(ASSETS.surfaces && { surfaces: ASSETS.surfaces }), ...(ASSETS.leaves && { leaves: ASSETS.leaves }) },
    {
      textures, leaves, leavesChanged: () => leavesChanged.forEach((redraw) => redraw()),
      sky: () => {}, cancelled: () => false,
    },
  );
  return { textures, leaves, leavesChanged };
}
