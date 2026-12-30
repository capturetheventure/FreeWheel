import { ALPINE_LOOKS } from './looks';
import { DWARF_PINE, LARCH, PINE, SPRUCE } from '../../plants/species';
import { ALPINE_COW } from '../../wildlife/coats';
import type { Biome } from '../biome';
import { createCrags } from './crags';
import { plant, turf } from './flora';
import { createAlpineGroundMaterial } from './ground';
import { alpineLand, type AlpineLand } from './land';
import { roadside } from './roadside';

/** Walls of pale limestone over spruce woods, meadows and scree. */
export const alpine: Biome = {
  name: 'alpine',
  land: alpineLand,
  landmarks(ground, textures, setting) {
    const { massifs, bands } = ground.land as AlpineLand;
    return createCrags(ground, [...massifs, ...bands], textures, alpine, setting);
  },
  groundMaterial: createAlpineGroundMaterial,
  meadow: {
    green: [0x40601a, 0x6f7d28],
    dry: 0x8f8240,
    high: 0x6a6f30,
    flowers: [0xe6a52c, 0xf1ead8, 0x3550b4],
  },
  flora: { species: [SPRUCE, PINE, LARCH, DWARF_PINE], plant, turf },
  road: {
    halfWidth: 3, wear: 0.8, cracks: 0.6, patches: 1.2, centreLine: 0, edgeLine: 1,
    gravel: [0x8f897e, 0xb4ada0],
  },
  roadside,
  atmosphere: {
    haze: 0.000012, mie: 1.1e-6, eye: 3600, bounce: [0.15, 0.15, 0.11], cloudShadow: 0.5,
    clouds: { heaped: 0.3, veils: 0.18, steps: 220 },
    hills: { radius: 2400, always: true },
  },
  livestock: [{
    beast: 'cow', coat: ALPINE_COW, count: [5, 10], every: [900, 1900], nearest: 12, fenced: false,
    feeds: (ground, x, y, z, flatness) => ground.wood(x, z, y, flatness) < 0.2 && ground.scree(x, z, y) < 0.35,
  }],
  looks: ALPINE_LOOKS,
};
