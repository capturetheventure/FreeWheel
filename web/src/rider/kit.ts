/** How the accent colour is laid out on the jersey, besides collar and cuffs. */
export const JERSEY_DESIGNS = ['band', 'hoops', 'chevron', 'shoulders'] as const;
export type JerseyDesign = (typeof JERSEY_DESIGNS)[number];

/** What a rider wears and rides, as sRGB colours. */
export interface KitColours {
  jersey: number;
  /** Design, cuffs and collar of the jersey. */
  jerseyAccent: number;
  shorts: number;
  socks: number;
  shoes: number;
  gloves: number;
  helmet: number;
  skin: number;
  hair: number;
  frame: number;
  /** Decals, bottle, bar ends. */
  frameAccent: number;
  tyreWall: number;
}

export interface Kit extends KitColours {
  design: JerseyDesign;
}

export const DEFAULT_KIT: Kit = {
  design: 'band',
  jersey: 0x1c57a5,
  jerseyAccent: 0xf0f0ec,
  shorts: 0x15171b,
  socks: 0x1c57a5,
  shoes: 0xf2f2ef,
  gloves: 0x1a1c20,
  helmet: 0xf4f4f1,
  skin: 0xc08a6a,
  hair: 0x2c2019,
  frame: 0xa8231c,
  frameAccent: 0xf0f0ec,
  tyreWall: 0x8a6642,
};

export type KitName = 'blue' | 'yellow' | 'green' | 'white';

/** The riders to choose from, in the order they are offered. */
export const KITS: Readonly<Record<KitName, { name: string; kit: Kit }>> = {
  blue: { name: 'Blue', kit: DEFAULT_KIT },
  yellow: {
    name: 'Yellow',
    kit: {
      design: 'hoops',
      jersey: 0xd8a013,
      jerseyAccent: 0x14161a,
      shorts: 0x15171b,
      socks: 0xf0f0ec,
      shoes: 0x1a1c20,
      gloves: 0x1a1c20,
      helmet: 0x1a1c20,
      skin: 0x6f452f,
      hair: 0x15100d,
      frame: 0x16181c,
      frameAccent: 0xd8a013,
      tyreWall: 0x202021,
    },
  },
  green: {
    name: 'Green',
    kit: {
      design: 'chevron',
      jersey: 0x2f7a55,
      jerseyAccent: 0xf0f0ec,
      shorts: 0x14261d,
      socks: 0x2f7a55,
      shoes: 0xf2f2ef,
      gloves: 0x14261d,
      helmet: 0x25674a,
      skin: 0xd9a988,
      hair: 0x5a3c22,
      frame: 0xe8e8e4,
      frameAccent: 0x2f7a55,
      tyreWall: 0x8a6642,
    },
  },
  white: {
    name: 'White',
    kit: {
      design: 'shoulders',
      jersey: 0xe9e9e5,
      jerseyAccent: 0xb3261e,
      shorts: 0x1a2946,
      socks: 0xb3261e,
      shoes: 0x16181c,
      gloves: 0x1a2946,
      helmet: 0xb3261e,
      skin: 0x9b6a4b,
      hair: 0x1c1512,
      frame: 0x24486f,
      frameAccent: 0xf0f0ec,
      tyreWall: 0x202021,
    },
  },
};

export const DEFAULT_KIT_NAME: KitName = 'blue';

export const isKitName = (name: string | null): name is KitName =>
  name !== null && Object.hasOwn(KITS, name);

/** Reads `kit` from a page address. */
export function kitSetting(params: URLSearchParams): { kit?: KitName } {
  const kit = params.get('kit');
  return isKitName(kit) ? { kit } : {};
}
