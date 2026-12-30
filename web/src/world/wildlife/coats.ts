import type { Coat } from '../biomes/biome';

/** Males are the colour of the earth they live on, and most females a smoky blue. */
export const RED_KANGAROO: Coat = {
  back: [0x85492f, 0x6f6660], belly: 0xb8a28a, face: 0x6b564b, cheek: 0xc4b7a6, dark: 0x2c2320, tail: 0x9c7c62, build: 1, size: 1,
};

/** Really brown rather than grey, with a dark face; a little smaller and stouter. */
export const WESTERN_GREY: Coat = {
  back: [0x6f5b49, 0x85735f], belly: 0xc3b399, face: 0x57463a, cheek: 0xa08d77, dark: 0x2a221d, tail: 0x55463a, build: 1.07, size: 0.93,
};

const PLAIN = { build: 1, size: 1 };

/** Red-brown and white, with a white face. */
export const PIED_COW: Coat = {
  ...PLAIN, back: [0x7a4526, 0x8d5a34], belly: 0xe2d8c8, face: 0xe6ddcf, cheek: 0xc79f8b, dark: 0x3a2c26, tail: 0xe0d6c6, patches: 0xe4dbcc,
};
/** Grey-brown all over, as they are kept on alps. */
export const ALPINE_COW: Coat = {
  ...PLAIN, back: [0x6f5b47, 0x8f7d69], belly: 0xb09f88, face: 0x4c3f35, cheek: 0xd2c6ae, dark: 0x2f2825, tail: 0x4d4238, size: 0.96,
};
export const SHEEP_COAT: Coat = {
  ...PLAIN, back: [0xcfc6b2, 0xddd6c6], belly: 0xcfc6b2, face: 0x3a3430, cheek: 0xcfc6b2, dark: 0x23201e, tail: 0xc9c0ac, fleece: true,
};
/** Shaggy brown, with a bare blue-grey throat below a black head. */
export const EMU_COAT: Coat = {
  ...PLAIN, back: [0x86715a, 0x9a866c], belly: 0x86715a, face: 0x8b8071, cheek: 0x7f95a3, dark: 0x2e2a27, tail: 0x5a4a3b, fleece: true,
};
