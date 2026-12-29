import { describe, expect, it } from 'vitest';
import { develop, developTable, GREY, tablePosition, TABLE_SIZE } from './grade';
import { ALPINE_LOOKS } from '../biomes/alpine/looks';
import { COUNTRYSIDE_LOOKS } from '../biomes/countryside/looks';
import { LOOKS, type Film, type Look, type Rgb } from './looks';
import { worldSettings } from './settings';

const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const grey = (v: number): Rgb => [v, v, v];
/** The shared ones, and those that are the countryside's own. */
const FILMS = {
  ...LOOKS,
  'day in the countryside': COUNTRYSIDE_LOOKS.day,
  'morning in the countryside': COUNTRYSIDE_LOOKS.morning,
};
const GRADED = ['day', 'day in the countryside', 'golden', 'morning', 'morning in the countryside'] as const;

describe('developing', () => {
  it('leaves greys grey without a grade', () => {
    for (const v of [0, 0.02, GREY, 1, 20]) {
      const [r, g, b] = develop(grey(v), LOOKS.neutral.film);
      expect(r).toBeCloseTo(g, 2);
      expect(b).toBeCloseTo(g, 2);
    }
  });

  it.each(Object.entries(FILMS))('of %s gets brighter with more light and stays in range', (_, { film }) => {
    let last = -1;
    for (let stops = -11; stops <= 7; stops += 0.25) {
      const developed = develop(grey(GREY * 2 ** stops), film);
      for (const v of developed) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      expect(luma(developed)).toBeGreaterThanOrEqual(last - 1e-6);
      last = luma(developed);
    }
    expect(last).toBeGreaterThan(0.95);
  });

  it.each(GRADED)('of %s has cooler shadows than highlights', (name) => {
    const warmth = (v: number) => {
      const [r, , b] = develop(grey(v), FILMS[name].film);
      return r - b;
    };
    expect(warmth(1.2)).toBeGreaterThan(warmth(0.025));
  });

  it.each(GRADED)('of %s gives shadows weight but keeps their detail', (name) => {
    const { film } = FILMS[name];
    const tone = (stops: number, f: Film = film) => luma(develop(grey(GREY * 2 ** stops), f)) * 255;
    // A dark surface in shade is clearly darker than without the grade.
    expect(tone(-3)).toBeLessThan(tone(-3, LOOKS.neutral.film) * 0.85);
    // Down to black shorts in shade, a stop of light shows at least half as much as without.
    for (let stops = -4; stops <= -1; stops++) {
      const step = (f: Film) => tone(stops, f) - tone(stops - 1, f);
      expect(step(film)).toBeGreaterThan(step(LOOKS.neutral.film) / 2);
    }
    // Clouds keep their shape.
    expect(tone(3.5) - tone(2.5)).toBeGreaterThan(5);
  });

  it('is looked up in the table where it was stored', () => {
    const { film } = LOOKS.golden;
    const table = developTable(film);
    const n = 25;
    const light = GREY * 2 ** (-11 + (18 * n) / (TABLE_SIZE - 1));
    expect(tablePosition(light) * (TABLE_SIZE - 1)).toBeCloseTo(n, 5);
    const at = (n * TABLE_SIZE * TABLE_SIZE + n * TABLE_SIZE + n) * 4;
    develop(grey(light), film).forEach((v, i) => expect(table[at + i]).toBeCloseTo(v, 5));
    expect(tablePosition(0)).toBe(0);
    expect(tablePosition(1e6)).toBe(1);
  });
});

describe.each<[string, Look]>([
  ['countryside', LOOKS.golden],
  ['alpine', ALPINE_LOOKS.golden],
])('a sunset, %s', (_, look) => {
  const { sunset, film, sun } = look;
  /** As shown on the display, 0 to 255. */
  const shown = (light: Rgb) => develop(light, film).map((v) => v * 255) as unknown as Rgb;

  it('has a low sun and light that is much warmer than the shade', () => {
    expect(sun.elevationDeg).toBeLessThan(12);
    expect(sunset!.sunlight[0] / sunset!.sunlight[2]).toBeGreaterThan(1.5);
    expect(sunset!.fill[2]).toBeGreaterThan(sunset!.fill[0]);
  });

  it('goes from orange at the sun to blue overhead', () => {
    const [r, g, b] = shown(sunset!.towards[0]);
    expect(r).toBeGreaterThan(g + 50);
    expect(g).toBeGreaterThan(b + 50);
    const [red, , blue] = shown(sunset!.zenith);
    expect(blue).toBeGreaterThan(red + 40);
  });

  it('keeps colour in the brightest sky, and clouds apart from it', () => {
    for (const light of [...sunset!.towards, ...sunset!.away, sunset!.zenith]) {
      expect(Math.min(...shown(light))).toBeLessThan(190);
      expect(luma(shown(light))).toBeGreaterThan(40);
    }
    const { aside, body } = sunset!.streaks;
    expect(luma(shown(aside)) - luma(shown(body))).toBeGreaterThan(20);
  });
});

it('only the evening has a painted sky', () => {
  const painted = (looks: Record<string, Look>) => Object.keys(looks).filter((name) => looks[name]!.sunset);
  expect(painted(LOOKS)).toEqual(['golden']);
  expect(painted(ALPINE_LOOKS)).toEqual(['golden']);
});

describe('settings from the page address', () => {
  const read = (query: string) => worldSettings(new URLSearchParams(query));

  it('are read', () => {
    expect(read('look=golden&quality=low&sun=20,180')).toEqual({
      look: 'golden',
      quality: 'low',
      sun: { elevationDeg: 20, bearingDeg: 180 },
    });
  });

  it('are left out when missing or nonsense', () => {
    expect(read('mock=1')).toEqual({});
    expect(read('look=toString&quality=best&sun=high')).toEqual({});
    expect(read('sun=20')).toEqual({});
  });

  it('keep the sun above the horizon', () => {
    expect(read('sun=-10,90').sun?.elevationDeg).toBe(3);
  });
});
