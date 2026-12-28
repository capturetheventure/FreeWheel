import type { DataTexture, WebGPURenderer } from 'three/webgpu';
import type { Pause } from '../slices';
import type { Supplies } from '../supplies';
import { drawPortraits } from './portraits';
import { growTree, type TreeModel } from './treeModels';

/** One species, ready to be planted. */
export interface Stocked {
  model: TreeModel;
  leaves: DataTexture;
  /** Its row in the sheet of portraits. */
  row: number;
}

/** The plants of one landscape and their portraits. */
export interface Stock {
  /** By index in `SPECIES`. */
  species: ReadonlyMap<number, Stocked>;
  portraits: ReturnType<typeof drawPortraits>;
  dispose(): void;
}

/**
 * Grows the species a landscape names in its `flora.species`, and no others:
 * their portraits are the largest textures there are. Every world has its own
 * and takes them with it. The portraits are drawn while other work goes on.
 */
export async function createStock(
  renderer: WebGPURenderer,
  names: readonly number[],
  { textures, leaves, leavesChanged }: Supplies,
  pause: Pause,
): Promise<Stock> {
  const species = new Map<number, Stocked>();
  for (const [row, name] of names.entries()) {
    const model = growTree(name);
    species.set(name, { model, leaves: leaves[model.foliage], row });
    await pause();
  }
  const grown = [...species.values()];
  const portraits = drawPortraits(renderer, grown.map((s) => s.model), grown.map((s) => s.leaves), textures);
  const redraw = () => void portraits.draw();
  leavesChanged.add(redraw);
  return {
    species,
    portraits,
    dispose() {
      leavesChanged.delete(redraw);
      portraits.dispose();
    },
  };
}
