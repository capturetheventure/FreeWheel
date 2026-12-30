import { createGroundMaterial } from '../../materials';
import { BIRCH, BUSH, LINDEN, OAK, PINE, SPRUCE } from '../../plants/species';
import { PIED_COW, SHEEP_COAT } from '../../wildlife/coats';
import type { Biome } from '../biome';
import { plant } from './flora';
import { countrysideLand, onPasture } from './land';
import { COUNTRYSIDE_LOOKS } from './looks';
import { roadside } from './roadside';

/** Fields, hedges and leafy woods between gentle hills. */
export const countryside: Biome = {
  name: 'countryside',
  land: countrysideLand,
  groundMaterial: createGroundMaterial,
  meadow: {
    green: [0x4b6a24, 0x5f7a2c],
    dry: 0x8f8b4c,
    high: 0x5f7a2c,
    flowers: [0xe9c13a, 0xf1ead8, 0x8c6fc0],
  },
  flora: {
    species: [OAK, BIRCH, SPRUCE, PINE, BUSH, LINDEN],
    plant,
    turf: () => ({ share: 1, height: 1, bloom: 0.2 }),
  },
  road: {
    halfWidth: 3.2, wear: 1, cracks: 1, patches: 1, centreLine: 1, edgeLine: 1,
    gravel: [0x756d61, 0x8a7f6d],
  },
  roadside,
  atmosphere: {
    haze: 0.000115, mie: 6e-6, eye: 400, bounce: [0.115, 0.13, 0.06], cloudShadow: 0.72,
    clouds: { heaped: 1, veils: 0.3, steps: 80 },
    hills: { radius: 900, always: false },
  },
  livestock: [
    { beast: 'cow', coat: PIED_COW, count: [5, 11], every: [520, 1300], nearest: 12, fenced: true, feeds: onPasture },
    { beast: 'sheep', coat: SHEEP_COAT, count: [8, 17], every: [520, 1300], nearest: 11, fenced: true, feeds: onPasture },
  ],
  looks: COUNTRYSIDE_LOOKS,
};
