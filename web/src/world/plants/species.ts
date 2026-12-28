/** Every kind of plant there is. Order matters: placement refers to species by index. */
export const SPECIES = [
  'oak', 'birch', 'spruce', 'pine', 'bush', 'linden', 'larch', 'dwarf pine',
  'desert oak', 'ghost gum', 'mulga', 'saltbush', 'spinifex',
  'heath', 'wattle', 'island pine',
] as const;
export type Species = (typeof SPECIES)[number];
export const OAK = 0;
export const BIRCH = 1;
export const SPRUCE = 2;
export const PINE = 3;
export const BUSH = 4;
export const LINDEN = 5;
export const LARCH = 6;
export const DWARF_PINE = 7;
export const DESERT_OAK = 8;
export const GHOST_GUM = 9;
export const MULGA = 10;
export const SALTBUSH = 11;
export const SPINIFEX = 12;
export const HEATH = 13;
export const WATTLE = 14;
export const ISLAND_PINE = 15;

/** Shrubs: they may stand closer to the road than trees. */
export const isLow = (species: number): boolean =>
  species === BUSH || species === DWARF_PINE || species === SALTBUSH || species === SPINIFEX || species === HEATH || species === WATTLE;
