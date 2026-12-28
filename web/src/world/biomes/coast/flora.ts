import { CLEAR } from '../../dimensions';
import type { Ground } from '../../ground';
import { clamp, fbm, hash2, mix, noise2, smoothstep } from '../../noise';
import { DWARF_PINE, HEATH, ISLAND_PINE, SALTBUSH, SPINIFEX, WATTLE } from '../../plants/species';
import type { PlantSpot } from '../biome';
import type { CoastLand } from './land';

/** Between the road and the sea nothing grows higher than riders can look over, for so many metres. */
const VIEW = 45;
/** Far from the road there are fewer plants, each for several. */
const WIDER = [1, 1.25, 1.45] as const;
/** Side of the squares of which a few hold a group of pines. */
const GROUP = 420;

/** Heath that closes into one thicket, cut low by the wind, and thins out over sand and rock. */
export function plant({ x, y, z, wood, zone, ground, random }: PlantSpot) {
  const land = ground.land as CoastLand;
  if (pines(land, x, z) && random(3) < (zone === 0 ? 0.1 : 0.35)) return { species: ISLAND_PINE, size: mix(0.5, 1.05, random(5)) };
  const road = zone === 0 ? ground.roadDistance(x, z) : Infinity;
  // Crews keep a strip clear; beyond it the thicket begins raggedly.
  const open = smoothstep(CLEAR.bush, CLEAR.bush + 5, road + 4 * noise2(x / 9, z / 9));
  // By the road, low bushes grow wherever there is soil, up to the edge of the sand.
  const bare = zone === 0 && road < 40 ? Math.max(land.sand(x, z), land.slab(x, z, y, 1)) * smoothstep(9, 15, road) : 1;
  const soil = y > land.shore.level + 2 ? 0.85 * smoothstep(0.5, 0.2, bare) : 0;
  if (random(3) > 1.25 * Math.max(wood * mix(0.85, 1, open), soil) + 0.03 * Number(wood > 0)) return null;
  // One kind rules a slope, another the next.
  const kind = clamp(0.5 + 0.9 * fbm(x / 85 + 4, z / 85, 2) + 0.5 * (random(4) - 0.5), 0, 0.999);
  const yellow = smoothstep(0.18, 0.4, noise2(x / 60 + 70, z / 60));
  const dice = random(11);
  let species = kind < 0.24 ? DWARF_PINE : kind > 0.86 ? SALTBUSH : HEATH;
  if (dice < 0.03 + 0.2 * yellow) species = WATTLE;
  else if (dice > 0.93) species = SPINIFEX;
  // Salt wind from the sea: the nearer, the lower.
  const sheltered = smoothstep(40, 260, land.shore.inland(x, z));
  let size = mix(0.72, 1.3, random(5) ** 1.3) * mix(0.85, 1.12, sheltered) * mix(0.6, 1, open) * WIDER[zone];
  if (species === SALTBUSH) size *= 1.5;
  if (species === SPINIFEX) size *= 1.5;
  if (species === DWARF_PINE) size *= 0.95;
  if (land.shore.landward(x, z) < 0 && road < VIEW) {
    size *= mix(0.75, 1, smoothstep(12, VIEW, road));
    if (species === WATTLE || species === DWARF_PINE) size *= 0.8;
  }
  return { species, size };
}

function pines({ shore }: CoastLand, x: number, z: number): boolean {
  const [i, j] = [Math.floor(x / GROUP), Math.floor(z / GROUP)];
  if (hash2(i, j, 650) > 0.3) return false;
  const [cx, cz] = [(i + mix(0.2, 0.8, hash2(i, j, 651))) * GROUP, (j + mix(0.2, 0.8, hash2(i, j, 652))) * GROUP];
  const c = shore.inland(x, z);
  return Math.hypot(x - cx, z - cz) < 26 && c > 45 && c < 330;
}

/** Fresh grass and tussocks along the verge, a few blades between the bushes. */
export function turf(ground: Ground, x: number, y: number, z: number) {
  const land = ground.land as CoastLand;
  const road = ground.roadDistance(x, z);
  const bare = Math.max(ground.land.scree(x, z, y, 0), 0.8 * land.sand(x, z)) * smoothstep(9, 15, road);
  const verge = smoothstep(17, 7, road);
  const patch = smoothstep(-0.3, 0.15, noise2(x / 11, z / 11 + 30));
  return { share: (1 - bare) * mix(0.3, 0.55 + 0.45 * patch, verge), height: mix(0.75, 1.35, 0.5 + 0.5 * noise2(x / 30, z / 30)), bloom: 0.12 };
}
