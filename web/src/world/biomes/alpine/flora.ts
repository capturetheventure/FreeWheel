import type { Ground } from '../../ground';
import { fbm, mix, smoothstep } from '../../noise';
import { DWARF_PINE, isLow, LARCH, PINE, SPRUCE } from '../../plants/species';
import type { PlantSpot } from '../biome';

/** Far from the road few trees have to make a closed forest, so they are larger. */
const FULLER = [1.12, 1.12, 1.24] as const;

/** Spruce below, then larch, then dwarf pine, then nothing but turf. */
export function plant(spot: PlantSpot) {
  const { x, y, z, wood, ground } = spot;
  const above = y - ground.treeline;
  const species = speciesAt(spot, above);
  if (species < 0) return null;
  const low = isLow(species);
  if (ground.scree(x, z, y) > (low ? 0.8 : 0.5)) return null;
  // Trees are lower and more crooked the higher up, and lowest at the edge of a wood.
  const size = low
    ? 1
    : mix(1.05, 0.5, smoothstep(-160, 60, above)) * mix(0.75, 1, smoothstep(0.2, 0.9, wood)) * FULLER[spot.zone]
      // Old ones stand among young ones.
      * mix(0.62, 1.3, spot.random(14));
  return { species, size };
}

/** Or -1. `above` is the height over the tree line. */
function speciesAt({ x, z, wood, zone, random }: PlantSpot, above: number): number {
  if (random(3) < wood * (zone === 0 ? 0.8 : 0.97)) {
    if (zone === 0 && above > -250 && random(5) < 0.2 * (1 - wood)) return DWARF_PINE;
    // A few stone pines stand among the last of the larches.
    if (random(4) < mix(0.05, 0.5, smoothstep(-260, -90, above) * (zone === 0 ? 1 : 0.5))) return LARCH;
    return random(12) < 0.6 * smoothstep(-300, -80, above) ? PINE : SPRUCE;
  }
  // Thickets reach higher than trees do.
  const thicket = fbm(x / 48 + 6, z / 48, 2) - 0.16 - 0.35 * smoothstep(20, 130, above);
  if (above > -230 && zone < 2 && random(5) < smoothstep(0, 0.08, thicket) * 0.8) return DWARF_PINE;
  // Single trees that stand on in the meadows.
  const alone = 0.1 * (1 - smoothstep(-60, 45, above));
  if (random(13) < alone) return random(4) < 0.8 ? LARCH : SPRUCE;
  return -1;
}

/** Turf gives way to stones: gradually with height, at once on scree. */
export function turf(ground: Ground, x: number, y: number, z: number) {
  const above = y - ground.treeline;
  const stony = Math.max(ground.scree(x, z, y), 0.42 * smoothstep(40, 420, above));
  return { share: 1 - stony * 0.97, height: mix(1, 0.66, smoothstep(-200, 160, above)), bloom: 0.26 };
}
