import { BufferAttribute, BufferGeometry, Vector3, type Box3 } from 'three/webgpu';
import { solidDistance, type Solid } from '../../rider/figure/solid';
import { meshingSolid } from '../../rider/figure/surface';
import { indexAttribute } from '../../rider/mesh/builder';
import { clamp } from '../noise';

/** Belly, dark, cheek, face, tail, shine and turn, as in the attributes `coat` and `fur`. */
export type Marks = [number, number, number, number, number, number, number];

/** An animal before it has a skin. */
export interface Flesh {
  solid: Solid;
  bounds: Box3;
  /** Side of the cells it is meshed with, metres. */
  cell: number;
  /** For each bone those that may move its points too, and over how much of a distance they take over, metres. */
  bones: readonly { nextTo: readonly number[]; handover: number }[];
  /** Which part of the coat a point has if it belongs to a bone. */
  marks(bone: number, p: Vector3, n: Vector3): Marks;
}

/** Points of a body with all that the shader has to know of them, see `body.ts`. */
export class Skin {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly bones: number[] = [];
  readonly weights: number[] = [];
  readonly coat: number[] = [];
  readonly fur: number[] = [];
  readonly index: number[] = [];

  /** Adds triangles that move with one bone. */
  rigid(points: readonly Vector3[], normals: readonly Vector3[], index: readonly number[], bone: number, coat: (at: number) => number[], fur: number[]): void {
    const first = this.position.length / 3;
    points.forEach((p, i) => {
      this.position.push(p.x, p.y, p.z);
      this.normal.push(...normals[i]!.toArray());
      this.bones.push(bone, 0, 0);
      this.weights.push(1, 0, 0);
      this.coat.push(...coat(i));
      this.fur.push(...fur);
    });
    for (const i of index) this.index.push(first + i);
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    const put = (name: string, values: number[], size: number) => geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
    put('position', this.position, 3);
    put('normal', this.normal, 3);
    put('bones', this.bones, 3);
    put('weights', this.weights, 3);
    put('coat', this.coat, 4);
    put('fur', this.fur, 4);
    geometry.setIndex(indexAttribute(this.index, this.position.length / 3));
    return geometry;
  }
}

/** One skin over all of it. Can be interrupted. */
export function* growSkin({ solid, bounds, cell, bones, marks: marksOf }: Flesh): Generator<void, Skin> {
  const { positions, normals, indices } = yield* meshingSolid(solid, bounds, cell);
  const skin = new Skin();
  for (const v of positions) skin.position.push(v);
  for (const v of normals) skin.normal.push(v);
  for (const i of indices) skin.index.push(i);

  const parts = solid.groups.flatMap((group) => group.parts);
  const nearest = new Float64Array(bones.length);
  const [p, n] = [new Vector3(), new Vector3()];
  for (let i = 0; i < positions.length; i += 3) {
    if (i % 192 === 0) yield;
    p.fromArray(positions, i);
    n.fromArray(normals, i);
    nearest.fill(Infinity);
    for (const { bone, primitive } of parts) nearest[bone] = Math.min(nearest[bone]!, primitive.distance(p.x, p.y, p.z));
    const own = nearest.indexOf(Math.min(...nearest));
    const movers = [[own, 1] as [number, number]];
    for (const bone of bones[own]!.nextTo) {
      const over = Math.min(bones[own]!.handover, bones[bone]!.handover);
      const share = clamp(1 - (nearest[bone]! - nearest[own]!) / over, 0, 1);
      if (share > 0) movers.push([bone, share * share * (3 - 2 * share)]);
    }
    movers.sort((a, b) => b[1] - a[1]);
    movers.length = Math.min(movers.length, 3);
    const sum = movers.reduce((s, [, w]) => s + w, 0);
    for (let k = 0; k < 3; k++) {
      skin.bones.push(movers[k]?.[0] ?? 0);
      skin.weights.push((movers[k]?.[1] ?? 0) / sum);
    }
    const hidden = [0.05, 0.14].reduce((h, d, k) => h + (k === 0 ? 0.4 : 0.6) * clamp(1 - solidDistance(solid, p.x + n.x * d, p.y + n.y * d, p.z + n.z * d) / d - 0.06, 0, 1), 0);
    // Where bones share a place, so do their marks: no border runs along a joint.
    const marks = new Float64Array(7);
    for (const [bone, weight] of movers) marksOf(bone, p, n).forEach((mark, k) => (marks[k]! += (mark * weight) / sum));
    const [belly, dark, cheek, face, tail, shine, turn] = marks as unknown as Marks;
    skin.coat.push(belly, dark, cheek, face);
    skin.fur.push(1 - 0.85 * hidden, tail, shine, turn);
  }
  return skin;
}
