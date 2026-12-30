import { DESERT_OAK, GHOST_GUM, MULGA, SALTBUSH, SPINIFEX } from '../../plants/species';
import { EMU_COAT, RED_KANGAROO } from '../../wildlife/coats';
import type { Biome } from '../biome';
import { createDomes } from './domes';
import { plant, turf } from './flora';
import { createOutbackGroundMaterial } from './ground';
import { outbackLand, type OutbackLand } from './land';
import { OUTBACK_LOOKS } from './looks';
import { roadside } from './roadside';

/** Red earth as flat as a table, with domes of sandstone standing on it. */
export const outback: Biome = {
  name: 'outback',
  land: outbackLand,
  landmarks: (ground, textures) => createDomes(ground, (ground.land as OutbackLand).domes, textures),
  groundMaterial: createOutbackGroundMaterial,
  meadow: {
    green: [0x7f7841, 0x978850],
    dry: 0xa8935c,
    high: 0x978850,
    flowers: [0xe9d9a0, 0xf1ead8, 0xd8b8c8],
  },
  flora: { species: [DESERT_OAK, GHOST_GUM, MULGA, SALTBUSH, SPINIFEX], plant, turf },
  road: {
    keeps: 'left', halfWidth: 3.4, wear: 0.7, cracks: 0.35, patches: 0.5, centreLine: 1, edgeLine: 1,
    gravel: [0x7e3512, 0xb05a24],
    earth: { dust: 0x8f4422, verge: [0x8a3910, 0xa94c17], chips: 0x6d4236, chipped: 0.45 },
  },
  roadside,
  atmosphere: {
    haze: 0.00005, mie: 2.4e-6, eye: 1500, bounce: [0.24, 0.1, 0.05], cloudShadow: 0.4, pollen: 0.25,
    clouds: { heaped: -1, veils: 0.14, steps: 120 },
    hills: { radius: 2400, always: true },
  },
  wildlife: {
    coat: RED_KANGAROO, across: [9.5, 13.5], spread: 18,
    firm: (ground, x, _y, z) => (ground.land as OutbackLand).rock(x, z) < -15,
  },
  livestock: [{
    beast: 'emu', coat: EMU_COAT, count: [3, 6], every: [2100, 3900], nearest: 14, fenced: false,
    feeds: (ground, x, _y, z) => (ground.land as OutbackLand).rock(x, z) < -15,
  }],
  looks: OUTBACK_LOOKS,
};
