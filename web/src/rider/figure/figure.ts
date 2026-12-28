import {
  Bone,
  DetachedBindMode,
  MathUtils,
  Matrix4,
  Skeleton,
  SkinnedMesh,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three/webgpu';
import type { Kit } from '../kit';
import { SharedCache } from '../mesh/shared';
import type { BodyMeasurements } from '../rig/body';
import { fitBike } from '../rig/bikeFit';
import { BONES, createPose, restInput, solvePose, type BonePose, type Pose } from '../rig/pose';
import { inSlices, slices } from '../../world/slices';
import { clothReady } from './cloth';
import { buildingFigure, buildingHeadgear } from './figureGeometry';
import { createFigureMaterials } from './figureMaterial';

/** A body that can be put into any pose of the rig. In bike space, under `object`. */
export interface Figure {
  object: Object3D;
  apply(pose: Pose): void;
  /** Another kit from the next frame on. */
  wear(kit: Kit): void;
  dispose(): void;
}

const shared = new SharedCache<Promise<BufferGeometry>>((made) => void made.then((geometry) => geometry.dispose()));

const ONE = new Vector3(1, 1, 1);

/** The built-in body, modelled in code. It takes a while, in which the page stays responsive. */
export function createFigure(body: BodyMeasurements, kit: Kit): Promise<Figure> {
  return createSkinned('figure', body, kit, buildingFigure);
}

/** Only the helmet and glasses, for a body from a file. */
export function createHelmet(body: BodyMeasurements, kit: Kit): Promise<Figure> {
  return createSkinned('helmet', body, kit, buildingHeadgear);
}

const thigh = new Vector3();
const trunk = new Vector3();

/** 0 with the thigh in line with the pelvis or at right angles to it, 1 folded up to the belly. */
function raised(pose: Pose, side: 'thighL' | 'thighR'): number {
  thigh.set(0, 1, 0).applyQuaternion(pose[side].quaternion);
  trunk.set(0, 1, 0).applyQuaternion(pose.pelvis.quaternion);
  return MathUtils.smoothstep(thigh.dot(trunk), -0.45, 0.45);
}

async function createSkinned(
  name: string,
  body: BodyMeasurements,
  kit: Kit,
  build: (body: BodyMeasurements, rest: Pose) => Generator<void, BufferGeometry>,
): Promise<Figure> {
  const rest = createPose();
  solvePose(body, fitBike(body), restInput(), rest);
  await clothReady();
  const { value: made, release } = shared.acquire(
    `${name}${JSON.stringify(body)}`,
    () => inSlices(build(body, rest), slices()),
  );
  const geometry = await made;
  const { materials, hips, wear } = createFigureMaterials(kit);

  // As on the bike, the bones stay out of the scene and in bike space.
  const matrixOf = ({ position, quaternion }: BonePose, out = new Matrix4()) =>
    out.compose(position, quaternion, ONE);
  const bones = BONES.map((boneName) => {
    const bone = new Bone();
    bone.name = boneName;
    return bone;
  });
  const skeleton = new Skeleton(bones, BONES.map((name) => matrixOf(rest[name]).invert()));
  const mesh = new SkinnedMesh(geometry, materials);
  mesh.name = name;
  mesh.bindMode = DetachedBindMode;
  mesh.bind(skeleton, new Matrix4());
  mesh.boundingSphere = new Sphere(new Vector3(0, 1, 0), 1.2 * (body.heightM / 1.8));
  mesh.castShadow = mesh.receiveShadow = true;

  return {
    object: mesh,
    wear,
    apply(pose) {
      BONES.forEach((name, i) => matrixOf(pose[name], bones[i]!.matrixWorld));
      hips.left.value = raised(pose, 'thighL');
      hips.right.value = raised(pose, 'thighR');
    },
    dispose() {
      mesh.removeFromParent();
      release();
      for (const material of materials) material.dispose();
      skeleton.dispose();
    },
  };
}
