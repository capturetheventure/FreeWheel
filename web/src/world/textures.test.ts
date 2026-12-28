import { expect, it } from 'vitest';
import { BIOMES } from './biomes';
import { packLeaves, packSurface } from './assets';
import { sunDirection, sunTransmittance } from './atmosphere';
import { cropAt, fieldEdge, woodland } from './landcover';
import { atOnce } from './slices';
import { coverageMipmaps, paintLeaves } from './textures';

it('keeps as many leaves in small mipmaps as in the full picture', () => {
  const { data, size } = atOnce(paintLeaves('broad', 128));
  const share = (level: Uint8Array) => {
    let passing = 0;
    for (let i = 3; i < level.length; i += 4) if (level[i]! > 127) passing++;
    return passing / (level.length / 4);
  };
  const levels = atOnce(coverageMipmaps(data, size));
  expect(levels).toHaveLength(8);
  const full = share(levels[0]!.data);
  expect(full).toBeGreaterThan(0.2);
  for (const level of levels.slice(1, 5)) expect(share(level.data)).toBeCloseTo(full, 1);
});

it('packs photographs around an average brightness', () => {
  const packed = packSurface([100, 100, 100, 255, 200, 200, 200, 255], [128, 128, 255, 255, 10, 20, 255, 255]);
  expect((packed[2]! + packed[6]!) / 2).toBeCloseTo(127, -1);
  expect([...packed.slice(4, 6)]).toEqual([10, 20]);
  // Transparent pixels take on a leaf's brightness instead of black.
  expect([...packLeaves([0, 0, 0, 0])]).toEqual([115, 128, 128, 0]);
});

it('turns the light of a low sun red', () => {
  const air = BIOMES.countryside.atmosphere;
  const [r, , b] = sunTransmittance(4, air);
  const [noonR, , noonB] = sunTransmittance(60, air);
  expect(r / b).toBeGreaterThan(4);
  expect(noonR / noonB).toBeLessThan(1.6);
  const south = sunDirection(30, 180);
  expect(south.z).toBeGreaterThan(0.8); // z points south
  expect(south.length()).toBeCloseTo(1);
});

it('gives every field one crop and a boundary', () => {
  let edges = 0;
  for (let x = 0; x < 2000; x += 3) {
    if (cropAt(x, 50) !== cropAt(x + 3, 50)) {
      expect(fieldEdge(x, 50)).toBeLessThan(3.1);
      edges++;
    }
  }
  expect(edges).toBeGreaterThan(5);
  expect(woodland(10, 10, 1)).toBe(woodland(10, 10, 1));
});
