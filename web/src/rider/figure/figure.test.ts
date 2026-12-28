import { Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { SharedCache } from '../mesh/shared';
import { measureBody } from '../rig/body';
import { fitBike } from '../rig/bikeFit';
import { BONES, createPose, restInput, solvePose } from '../rig/pose';
import { bodyShape } from './anatomy';
import { foldAt, FOLD_TILE } from './cloth';
import { buildFigure } from './figureGeometry';
import { meshSolid } from './surface';
import { GIRTH } from './tailoring';

for (const size of [{ heightM: 1.6, build: 0.9 }, { heightM: 1.95, build: 1.25 }]) {
  describe(`the ${size.heightM} m body`, () => {
    const body = measureBody(size);
    const rest = createPose();
    solvePose(body, fitBike(body), restInput(), rest);

    it('is one closed surface facing outward', () => {
      const { solid, bounds } = bodyShape(body, rest);
      const { positions, normals, indices } = meshSolid(solid, bounds, 0.012 * (size.heightM / 1.8));
      const edges = new Map<string, number>();
      const corner = [0, 1, 2].map(() => new Vector3()) as [Vector3, Vector3, Vector3];
      const normal = new Vector3();
      let volume = 0;
      let backward = 0;
      for (let i = 0; i < indices.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          corner[k]!.fromArray(positions, indices[i + k]! * 3);
          const a = indices[i + k]!;
          const b = indices[i + ((k + 1) % 3)]!;
          edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1);
        }
        const [a, b, c] = corner;
        volume += a.dot(normal.crossVectors(b, c)) / 6;
        const face = b.clone().sub(a).cross(c.clone().sub(a));
        if (face.dot(normal.fromArray(normals, indices[i]! * 3)) < 0) backward++;
      }
      let open = 0;
      for (const [edge, count] of edges) {
        const [a, b] = edge.split('>');
        if (edges.get(`${b}>${a}`) !== count) open++;
      }
      expect(open).toBe(0);
      expect(backward / (indices.length / 3)).toBeLessThan(0.005);
      // Without head and hands, a person of this size holds roughly this much.
      expect(volume).toBeGreaterThan(0.035);
      expect(volume).toBeLessThan(0.11);
    });

    it('is fully carried by bones that exist', () => {
      const geometry = buildFigure(body, rest);
      const weights = geometry.getAttribute('skinWeight').array;
      const bones = geometry.getAttribute('skinIndex').array;
      for (let i = 0; i < weights.length; i += 4) {
        expect(weights[i]! + weights[i + 1]! + weights[i + 2]! + weights[i + 3]!).toBe(255);
      }
      expect(Math.max(...new Set(bones))).toBeLessThan(BONES.length);
      expect([...geometry.getAttribute('position').array].every(Number.isFinite)).toBe(true);
      expect(geometry.getAttribute('position').count).toBeLessThan(45000);
      // WebGPU guarantees eight vertex buffers.
      expect(Object.keys(geometry.attributes).length).toBeLessThanOrEqual(8);
    });
  });
}

it('cuts the cloth without tearing it', () => {
  const body = measureBody({ heightM: 1.8, build: 1 });
  const rest = createPose();
  solvePose(body, fitBike(body), restInput(), rest);
  const geometry = buildFigure(body, rest);
  const [clothes, gear] = geometry.groups;
  expect(clothes!.count + gear!.count).toBe(geometry.index!.count);
  const position = geometry.getAttribute('position');
  const weave = geometry.getAttribute('weave');
  const at = new Map<string, number>();
  const edges = new Map<string, number>();
  const corner = (i: number) => {
    const v = geometry.index!.getX(i);
    const key = [position.getX(v), position.getY(v), position.getZ(v)].join();
    if (!at.has(key)) at.set(key, at.size);
    return at.get(key)!;
  };
  const spine = [rest.pelvis.position, rest.neck.position] as const;
  const middle = new Vector3();
  let torn = 0;
  for (let i = 0; i < clothes!.count; i += 3) {
    const u = [0, 1, 2].map((k) => weave.getX(geometry.index!.getX(i + k)));
    middle.fromBufferAttribute(position as never, geometry.index!.getX(i));
    // On the trunk's own axis, in the collar and on the saddle, there is no way round.
    const atEnd = spine.some((end) => Math.abs(middle.x) < 0.05 && end.distanceTo(middle) < 0.13);
    if (!atEnd && Math.max(...u) - Math.min(...u) > (Math.PI / 2) * GIRTH.trunk) torn++;
    for (let k = 0; k < 3; k++) {
      const [a, b] = [corner(i + k), corner(i + ((k + 1) % 3))];
      edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1);
    }
  }
  // Doubled vertices along the cuts still lie on top of each other.
  let open = 0;
  for (const [edge, count] of edges) {
    if (edges.get(edge.split('>').reverse().join('>')) !== count) open++;
  }
  expect(open).toBe(0);
  // No triangle spans the place where the way round a limb starts again. Tips of
  // limbs lie on the axis too: the kneecaps, and the feet inside the shoes.
  expect(torn).toBeLessThan(8);
});

it('repeats the folds without a seam', () => {
  for (let i = 0; i < 40; i++) {
    const t = (i / 40) * FOLD_TILE;
    expect(foldAt(FOLD_TILE, t)).toBeCloseTo(foldAt(0, t), 9);
    expect(foldAt(t, -FOLD_TILE)).toBeCloseTo(foldAt(t, 0), 9);
  }
});

it('shares what is alike and frees it after the last use', () => {
  const freed: string[] = [];
  const cache = new SharedCache<string>((value) => freed.push(value));
  const a = cache.acquire('k', () => 'one');
  const b = cache.acquire('k', () => 'two');
  expect(b.value).toBe('one');
  a.release();
  a.release();
  expect(freed).toEqual([]);
  b.release();
  expect(freed).toEqual(['one']);
  expect(cache.size).toBe(0);
});
