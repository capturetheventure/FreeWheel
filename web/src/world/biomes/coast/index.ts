import { DWARF_PINE, HEATH, ISLAND_PINE, SALTBUSH, SPINIFEX, WATTLE } from '../../plants/species';
import { WESTERN_GREY } from '../../wildlife/coats';
import type { Biome } from '../biome';
import { createRocks } from './boulders';
import { plant, turf } from './flora';
import { createCoastGroundMaterial } from './ground';
import { coastLand, firm, type CoastLand } from './land';
import { COAST_LOOKS } from './looks';
import { roadside } from './roadside';
import { createSea } from './sea';

const atmosphere: Biome['atmosphere'] = {
  haze: 0.00003, mie: 2.2e-6, eye: 900, bounce: [0.2, 0.19, 0.16], cloudShadow: 0.35, pollen: 0,
  clouds: { heaped: 0.45, veils: 0.12, steps: 64 },
  hills: { radius: 1500, always: false },
};

/** White beaches in turquoise bays, between headlands of granite and heath. */
export const coast: Biome = {
  name: 'coast',
  land: (route, lowest) => coastLand(route, lowest),
  *landmarks(ground, textures) {
    return yield* createRocks(ground, textures, (ground.land as CoastLand).bounds);
  },
  groundMaterial: (textures, biome, { sea }) => createCoastGroundMaterial(textures, biome, sea!),
  sea: (textures, ground) => createSea(textures, (ground.land as CoastLand).shore.level, atmosphere),
  meadow: {
    green: [0x4a5626, 0x6a6c38],
    dry: 0x92854e,
    high: 0x7d8440,
    flowers: [0xe6c84a, 0xf1ead8, 0xc995b8],
  },
  flora: { species: [HEATH, DWARF_PINE, SALTBUSH, WATTLE, SPINIFEX, ISLAND_PINE], spacing: [4.4, 6.5, 13], carpet: true, plant, turf },
  road: {
    keeps: 'left', halfWidth: 3.3, wear: 0.6, cracks: 0.2, patches: 0.15, centreLine: 1, edgeLine: 1,
    gravel: [0x9a5a30, 0xc08a58],
    earth: { dust: 0xb08a66, verge: [0x98643c, 0xb98a5c], chips: 0xa09c96, chipped: 1 },
  },
  roadside,
  atmosphere,
  wildlife: { coat: WESTERN_GREY, across: [9, 13], spread: 3.6, firm },
  looks: COAST_LOOKS,
};
