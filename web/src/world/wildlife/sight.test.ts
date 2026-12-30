import { expect, it } from 'vitest';
import { SHOWN, sizeAt } from './sight';

it.each(['high', 'medium', 'low'] as const)('lets animals grow out of nothing as they come nearer, on %s', (tier) => {
  expect(sizeAt(SHOWN[tier] + 50, tier)).toBe(0);
  expect(sizeAt(SHOWN[tier], tier)).toBe(0);
  expect(sizeAt(SHOWN[tier] - 1, tier)).toBeLessThan(0.05);
  expect(sizeAt(SHOWN[tier] - 100, tier)).toBe(1);
  expect(sizeAt(0, tier)).toBe(1);
});

it('draws fewer of them on low', () => {
  expect(sizeAt(310, 'low')).toBe(0);
  expect(sizeAt(310, 'high')).toBe(1);
});
