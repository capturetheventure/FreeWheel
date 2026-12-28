import { mix, smoothstep } from '../noise';
import type { Film, Rgb } from './looks';

/** Entries along each side of the lookup table. */
export const TABLE_SIZE = 40;
/** Darkest and brightest light in the table, in stops from middle grey. */
export const DARKEST = -11;
export const BRIGHTEST = 7;
export const GREY = 0.18;

const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
const luma = (c: Rgb) => c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
const each = (c: Rgb, f: (value: number, channel: 0 | 1 | 2) => number): Rgb => [
  f(c[0], 0),
  f(c[1], 1),
  f(c[2], 2),
];

/**
 * Linear scene light (Rec. 709 primaries, already exposed) to sRGB values as
 * the display takes them, 0 to 1. Contrast and white balance act on light,
 * before the film curve; tones are split and saturation set on what the film
 * curve leaves, where equal steps look equal.
 */
export function develop(light: Rgb, film: Film): Rgb {
  const exposed = each(light, (v, i) => GREY * ((v * film.balance[i]) / GREY) ** film.contrast);
  let c = each(filmCurve(exposed), encode);

  // Greens: less of them, and warmer.
  const green = Math.max(0, c[1] - Math.max(c[0], c[2])) * film.olive;
  c = [c[0] + green * 0.42, c[1] - green * 0.34, c[2] + green * 0.1];

  const bright = luma(c);
  c = each(c, (v) => bright + (v - bright) * film.saturation);

  // Shadows get weight. Taking the same share from all channels keeps their
  // colour. What is nearly black already is let off, so that detail stays apart.
  const weight = 1 - film.depth * (1 - bright) ** 3 * mix(0.35, 1, smoothstep(0, 0.16, bright));
  c = each(c, (v) => v * weight);

  // Pure black and white stay as they are.
  const dark = (1 - bright) ** 2 * smoothstep(0, 0.12, bright);
  const light2 = bright ** 2 * smoothstep(1, 0.88, bright);
  c = each(c, (v, i) => v + film.shadows[i] * dark + film.highlights[i] * light2 * 2);
  return each(c, (v) => Math.min(Math.max(v, 0), 1));
}

/**
 * The film curve of the Academy Color Encoding System as fitted by Stephen
 * Hill; the same as three's ACESFilmicToneMapping.
 */
export function filmCurve(light: Rgb): Rgb {
  const [r, g, b] = each(light, (v) => v / 0.6);
  const film: Rgb = [
    0.59719 * r + 0.35458 * g + 0.04823 * b,
    0.076 * r + 0.90834 * g + 0.01566 * b,
    0.0284 * r + 0.13383 * g + 0.83777 * b,
  ];
  const [x, y, z] = each(
    film,
    (v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081),
  );
  return each(
    [
      1.60475 * x - 0.53108 * y - 0.07367 * z,
      -0.10208 * x + 1.10813 * y - 0.00605 * z,
      -0.00327 * x - 0.07276 * y + 1.07602 * z,
    ],
    (v) => Math.min(Math.max(v, 0), 1),
  );
}

/** Display-linear to sRGB. */
const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** Where light is found in the table, 0 to 1. The shader does the same. */
export function tablePosition(light: number): number {
  const stops = Math.log2(Math.max(light, 1e-9) / GREY);
  return Math.min(Math.max((stops - DARKEST) / (BRIGHTEST - DARKEST), 0), 1);
}

/** RGBA per entry, red running fastest. */
export function developTable(film: Film): Float32Array {
  const table = new Float32Array(TABLE_SIZE ** 3 * 4);
  const light = Array.from({ length: TABLE_SIZE }, (_, i) =>
    i === 0 ? 0 : GREY * 2 ** mix(DARKEST, BRIGHTEST, i / (TABLE_SIZE - 1)),
  );
  let at = 0;
  for (const b of light) {
    for (const g of light) {
      for (const r of light) {
        table.set(develop([r, g, b], film), at);
        table[at + 3] = 1;
        at += 4;
      }
    }
  }
  return table;
}
