import { describe, expect, it } from 'vitest';
import { atOnce } from '../slices';
import { FAR, growingKangaroo, NEAR } from './body';
import { BONES } from './pose';

describe.each([['near', NEAR, 14_000], ['far', FAR, 2800]] as const)('the body seen from %s', (_, detail, most) => {
  const geometry = atOnce(growingKangaroo(1, detail));
  const [bones, weights] = [geometry.getAttribute('bones'), geometry.getAttribute('weights')];

  it('is no more than it has to be', () => {
    expect(geometry.index!.count / 3).toBeLessThan(most);
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox!;
    expect(max.y).toBeGreaterThan(1.1);
    expect(min.y).toBeGreaterThan(-0.05);
    expect(min.z).toBeLessThan(-1);
    // As much of it on one side as on the other.
    expect(min.x + max.x).toBeCloseTo(0, 2);
  });

  it('is moved by every bone, and all of every point by some', () => {
    const used = new Set<number>();
    for (let i = 0; i < bones.count; i++) {
      expect(weights.getX(i) + weights.getY(i) + weights.getZ(i)).toBeCloseTo(1, 5);
      used.add(bones.getX(i));
    }
    expect(used.size).toBe(BONES.length);
  });

  it('is in one piece but for ears and eyes', () => {
    const index = geometry.index!;
    const parent = Array.from({ length: bones.count }, (_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
    for (let i = 0; i < index.count; i += 3) {
      parent[root(index.getX(i))] = root(index.getX(i + 1));
      parent[root(index.getX(i))] = root(index.getX(i + 2));
    }
    const sizes = new Map<number, number>();
    for (let i = 0; i < parent.length; i++) sizes.set(root(i), (sizes.get(root(i)) ?? 0) + 1);
    expect([...sizes.values()].filter((n) => n > 60)).toHaveLength(1);
  });
});
