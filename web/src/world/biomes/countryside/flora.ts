import { fieldEdge } from '../../landcover';
import { clamp, fbm, mix, smoothstep } from '../../noise';
import { BIRCH, BUSH, LINDEN, OAK, PINE, SPRUCE } from '../../plants/species';
import type { PlantSpot } from '../biome';

/** Woods, hedges along the fields, and single trees and bushes in between. */
export function plant({ x, y, z, wood, farmed, zone, spacing, random }: PlantSpot) {
  const chance = random(3);
  let species = -1;
  let size = 1;
  if (chance < wood * 0.88) {
    species = treeSpecies(x, z, y, random(4));
    // Trees at the edge of a wood are lower and there are bushes among them.
    size = mix(0.68, 1, smoothstep(0.2, 0.9, wood));
    if (zone === 0 && random(5) < 0.12 + 0.35 * (1 - wood)) species = BUSH;
  } else if (farmed > 0.5) {
    // Hedgerows follow the edges of fields.
    if (fieldEdge(x, z) < spacing * 0.36 && fbm(x / 340, z / 340 + 5, 1) > -0.12) {
      if (random(5) < 0.16) species = random(4) < 0.6 ? OAK : BIRCH;
      else if (random(5) < 0.9) species = BUSH;
    }
  } else if (chance > 1 - [0.012, 0.014, 0.016][zone]!) {
    species = random(4) < 0.55 ? OAK : random(4) < 0.8 ? BIRCH : SPRUCE;
  } else if (zone === 0 && chance > 0.93 && fbm(x / 60, z / 60, 2) > 0.12) {
    species = BUSH;
  }
  if (species < 0) return null;
  if (species === OAK && random(11) < 0.45) species = LINDEN;
  // Far hedges are made of few, wide bushes.
  return { species, size: species === BUSH && zone === 2 ? 1.7 : size };
}

/** Conifers higher up and in patches lower down; birches where the wood thins. */
function treeSpecies(x: number, z: number, elevation: number, dice: number): number {
  const patch = fbm(x / 260 + 31, z / 260 - 17, 2);
  const conifers = clamp(0.24 + patch * 1.5 + smoothstep(500, 1400, elevation) * 0.75, 0.03, 0.97);
  if (dice < conifers) return dice < conifers * 0.8 ? SPRUCE : PINE;
  return (dice - conifers) / (1 - conifers) < 0.68 ? OAK : BIRCH;
}
