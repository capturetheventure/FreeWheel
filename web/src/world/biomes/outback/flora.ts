import type { Ground } from '../../ground';
import { fbm, mix, noise2, smoothstep } from '../../noise';
import { DESERT_OAK, GHOST_GUM, MULGA, SALTBUSH, SPINIFEX } from '../../plants/species';
import type { PlantSpot } from '../biome';
import { creek, type OutbackLand } from './land';

/** Square metres of open plain to each tree, shrub and hummock. Never a wood. */
const PER_TREE = 2100;
const PER_SHRUB = 130;
const PER_HUMMOCK = 60;

export function plant({ x, z, wood, zone, spacing, ground, random }: PlantSpot) {
  const inside = (ground.land as OutbackLand).rock(x, z);
  if (inside > -7) return null;
  const area = spacing * spacing;
  // Plants stand in loose groups, with whole stretches of next to nothing between them.
  const crowd = smoothstep(-0.34, 0.4, fbm(x / 230 + 3, z / 230, 2) + 0.3 * noise2(x / 1300, z / 1300 + 8));
  const thin = mix(0.3, 2.1, crowd ** 1.5);
  const trees = Math.max((area / PER_TREE) * thin, wood * (zone === 0 ? 0.3 : 0.45));
  const chance = random(3);
  if (chance < trees) {
    const dice = random(4);
    // Along a creek the old gums find water; desert oaks keep to groves of their own.
    const grove = smoothstep(0.02, 0.3, noise2(x / 520 + 30, z / 520));
    const species = creek(x, z) > 0.3
      ? dice < 0.72 ? GHOST_GUM : MULGA
      : dice < 0.12 + 0.55 * grove ? DESERT_OAK : dice < 0.32 + 0.4 * grove ? GHOST_GUM : MULGA;
    // Young ones among old ones.
    return { species, size: mix(0.42, 1.2, random(5) ** 0.8) };
  }
  const shrubs = trees + (area / PER_SHRUB) * mix(0.25, 1.5, crowd) + wood * 0.35;
  if (chance < shrubs) return { species: SALTBUSH, size: mix(0.5, 1.75, random(5) ** 2.2) * (zone === 2 ? 1.25 : 1) };
  const spiky = smoothstep(-0.1, 0.3, noise2(x / 330, z / 330 + 50));
  if (zone < 2 && chance < shrubs + (area / PER_HUMMOCK) * spiky) return { species: SPINIFEX, size: mix(0.75, 1.3, random(5)) };
  return null;
}

/** Dry grass in tufts, thick in patches and missing between them. */
export function turf(ground: Ground, x: number, y: number, z: number) {
  const bare = ground.land.scree(x, z, y, 0);
  // What little rain falls on the road runs off to either side of it.
  const watered = 0.4 * smoothstep(10, 5.5, ground.roadDistance(x, z)) * smoothstep(-0.25, 0.2, noise2(x / 13, z / 13 + 70));
  return { share: 0.05 + 0.42 * (1 - bare) ** 1.4 + watered, height: mix(0.62, 1.05, 1 - bare), bloom: 0.015 };
}
