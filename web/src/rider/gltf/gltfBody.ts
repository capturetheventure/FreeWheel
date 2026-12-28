import {
  Box3,
  Color,
  DetachedBindMode,
  Group,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  type Bone,
  type Material,
  type Object3D,
  type SkinnedMesh,
} from 'three/webgpu';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { Figure } from '../figure/figure';
import type { Kit, KitColours } from '../kit';
import type { BodyMeasurements } from '../rig/body';
import { rad } from '../rig/bikeFit';
import { aim } from '../rig/ik';
import { BONES, type BoneName, type Pose } from '../rig/pose';
import { matchBones, type BoneMap } from './boneNames';

const UP = new Vector3(0, 1, 0);

/** How far finger joints bend from flat to close round a brake hood. */
const FINGER_CURL = rad(-42);
const THUMB_CURL = rad(-12);

interface Joint {
  /** The rig's joint in the file's rest pose, and the rig's axes there. */
  position: Vector3;
  quaternion: Quaternion;
}

/** A rigged body from a file, measured and ready to ride. */
export interface GltfBody {
  /** Its proportions, scaled to the height asked for. The bike is fitted to these. */
  measurements: BodyMeasurements;
  hasHelmet: boolean;
  createFigure(kit: Kit): Figure;
}

/**
 * Works out how a rigged model in a T or A pose follows the rig. Throws, with
 * the reason, if it can't. The model may face any way and have any size.
 */
export function readGltfBody(
  scene: Object3D,
  heightM: number,
  build: number,
  boneMap?: BoneMap,
): GltfBody {
  scene.updateMatrixWorld(true);
  const bones = bonesOf(scene);
  const { map, missing } = matchBones(bones.map((bone) => bone.name), boneMap);
  if (missing.length > 0) {
    throw new Error(`no bone found for ${missing.join(', ')} among: ${bones.map((b) => b.name).join(', ')}`);
  }
  const at = (name: keyof BoneMap): Vector3 =>
    new Vector3().setFromMatrixPosition(bones.find((bone) => bone.name === map[name])!.matrixWorld);
  const middle = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);

  const box = new Box3().setFromObject(scene, true);
  const height = box.max.y - box.min.y;
  if (!(height > 0)) throw new Error('the model is empty');
  const scale = heightM / height;

  // --- Where the rig's joints are in the rest pose ---
  const hips = middle(at('thighL'), at('thighR'));
  const shoulders = middle(at('upperArmL'), at('upperArmR'));
  const spine = shoulders.clone().sub(hips);
  const trunk = spine.length();
  spine.normalize();
  const right = at('thighR').sub(at('thighL')).normalize();
  const forward = new Vector3().crossVectors(UP, right).normalize();
  const backward = forward.clone().negate();
  const s = height / 1.8;

  const toes = (side: 'L' | 'R') => {
    if (map[`toes${side}`] !== undefined) return at(`toes${side}`);
    // No toe bone: the ball of an average foot.
    return at(`foot${side}`).addScaledVector(forward, 0.068 * height).setY(box.min.y);
  };
  const joint = (position: Vector3, along: Vector3, front: Vector3): Joint => ({
    position,
    quaternion: aim(along, front, new Quaternion()),
  });
  const neckJoint = shoulders.clone().addScaledVector(spine, 0.02 * s).addScaledVector(forward, -0.03 * s);
  const rest = {
    pelvis: joint(hips, spine, forward),
    abdomen: joint(hips.clone().addScaledVector(spine, 0.21 * trunk), spine, forward),
    chest: joint(hips.clone().addScaledVector(spine, 0.47 * trunk), spine, forward),
    neck: joint(neckJoint, at('head').sub(neckJoint), forward),
    head: joint(at('head'), UP, forward),
  } as Record<BoneName, Joint>;
  for (const side of ['L', 'R'] as const) {
    const [shoulder, elbow, wrist] = [at(`upperArm${side}`), at(`forearm${side}`), at(`hand${side}`)];
    const [hip, knee, ankle] = [at(`thigh${side}`), at(`shin${side}`), at(`foot${side}`)];
    const reach = wrist.clone().sub(elbow);
    const backOfHand = new Vector3().crossVectors(reach, forward);
    if (side === 'L') backOfHand.negate();
    rest[`upperArm${side}`] = joint(shoulder, elbow.clone().sub(shoulder), backward);
    rest[`forearm${side}`] = joint(elbow, reach, backward);
    rest[`hand${side}`] = joint(wrist, reach, backOfHand);
    rest[`thigh${side}`] = joint(hip, knee.clone().sub(hip), forward);
    rest[`shin${side}`] = joint(knee, ankle.clone().sub(knee), forward);
    rest[`foot${side}`] = joint(ankle, forward, UP);
  }

  const span = (a: keyof BoneMap, b: keyof BoneMap) => (at(a).distanceTo(at(b)) * scale);
  const mean = (f: (side: 'L' | 'R') => number) => (f('L') + f('R')) / 2;
  const measurements: BodyMeasurements = {
    heightM,
    build,
    thigh: mean((side) => span(`thigh${side}`, `shin${side}`)),
    shin: mean((side) => span(`shin${side}`, `foot${side}`)),
    ankleBack: mean((side) => toes(side).sub(at(`foot${side}`)).dot(forward) * scale),
    ankleUp: mean((side) => (at(`foot${side}`).y - box.min.y) * scale),
    trunk: trunk * scale,
    neck: neckJoint.distanceTo(at('head')) * scale,
    upperArm: mean((side) => span(`upperArm${side}`, `forearm${side}`)),
    forearm: mean((side) => span(`forearm${side}`, `hand${side}`)),
    hand: 0.048 * heightM,
    hipHalf: span('thighL', 'thighR') / 2,
    shoulderHalf: span('upperArmL', 'upperArmR') / 2,
  };

  // --- For each of the file's bones, how it hangs on the rig or on its parent ---
  const sizing = new Matrix4().makeScale(scale, scale, scale);
  const plan = bones.map((bone) => {
    const rigBone = BONES.find((name) => map[name] === bone.name);
    const parent = bones.indexOf(bone.parent as Bone);
    if (rigBone) {
      // Its rest place seen from the rig's joint: constant, whatever the pose.
      const { position, quaternion } = rest[rigBone];
      const offset = new Matrix4()
        .compose(position, quaternion, new Vector3(1, 1, 1))
        .invert()
        .multiply(bone.matrixWorld);
      return { rigBone, offset: new Matrix4().copy(sizing).multiply(offset), parent };
    }
    if (parent < 0) return { rigBone: undefined, offset: sizing.clone().multiply(bone.matrixWorld), parent };
    const offset = bones[parent]!.matrixWorld.clone().invert().multiply(bone.matrixWorld);
    const side = handAbove(bone, map);
    if (side) curl(offset, bone, bones[parent]!, rest[`hand${side}`].quaternion);
    return { rigBone: undefined, offset, parent };
  });

  let hasHelmet = false;
  scene.traverse((node) => {
    if (/helmet/i.test(node.name)) hasHelmet = true;
  });

  return {
    measurements,
    hasHelmet,
    createFigure: (kit) => createGltfFigure(scene, plan, heightM, kit),
  };
}

interface Hanging {
  rigBone: BoneName | undefined;
  offset: Matrix4;
  parent: number;
}

const ONE = new Vector3(1, 1, 1);

function createGltfFigure(scene: Object3D, plan: Hanging[], heightM: number, kit: Kit): Figure {
  // Its own skeleton and materials; geometry and textures stay shared.
  const copy = SkeletonUtils.clone(scene);
  const bones = bonesOf(copy);
  const meshes: SkinnedMesh[] = [];
  copy.traverse((node) => {
    if ((node as SkinnedMesh).isSkinnedMesh) meshes.push(node as SkinnedMesh);
  });
  const object = new Group();
  object.name = 'figure';
  const materials: Material[] = [];
  const dyed: { colour: Color; piece: keyof KitColours }[] = [];
  const own = (material: Material): Material => {
    const mine = material.clone();
    // A material named after a piece of kit is dyed in its colour.
    const piece = Object.keys(kit).find((key) => key.toLowerCase() === material.name.toLowerCase());
    if (piece && piece !== 'design' && 'color' in mine) {
      dyed.push({ colour: mine.color as Color, piece: piece as keyof KitColours });
    }
    materials.push(mine);
    return mine;
  };
  for (const mesh of meshes) {
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
    // As with the built-in body, bones live in bike space, outside the scene.
    mesh.bindMode = DetachedBindMode;
    mesh.bind(mesh.skeleton, new Matrix4());
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);
    mesh.boundingSphere = new Sphere(new Vector3(0, 1, 0), 1.2 * (heightM / 1.8));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.clear();
    object.add(mesh);
  }

  const wear = (next: Kit) => {
    for (const { colour, piece } of dyed) colour.set(next[piece]);
  };
  wear(kit);

  const posed = new Matrix4();
  return {
    object,
    wear,
    apply(pose: Pose) {
      plan.forEach(({ rigBone, offset, parent }, i) => {
        const world = bones[i]!.matrixWorld;
        if (rigBone) {
          const { position, quaternion } = pose[rigBone];
          world.multiplyMatrices(posed.compose(position, quaternion, ONE), offset);
        } else if (parent >= 0) {
          world.multiplyMatrices(bones[parent]!.matrixWorld, offset);
        } else {
          world.copy(offset);
        }
      });
    },
    dispose() {
      object.removeFromParent();
      for (const material of materials) material.dispose();
      for (const mesh of meshes) mesh.skeleton.dispose();
    },
  };
}

/** Bones in an order where every parent comes before its children. */
function bonesOf(scene: Object3D): Bone[] {
  const bones: Bone[] = [];
  scene.traverse((node) => {
    if ((node as Bone).isBone) bones.push(node as Bone);
  });
  return bones;
}

/** Which hand a bone belongs to, if it is a finger's. */
function handAbove(bone: Bone, map: BoneMap): 'L' | 'R' | undefined {
  for (let node = bone.parent; node; node = node.parent) {
    if (node.name === map.handL) return 'L';
    if (node.name === map.handR) return 'R';
  }
  return undefined;
}

/** Bends a finger joint toward the palm, in place. */
function curl(offset: Matrix4, bone: Bone, parent: Bone, hand: Quaternion): void {
  const across = new Vector3(1, 0, 0).applyQuaternion(hand);
  const parentTurn = new Quaternion().setFromRotationMatrix(rotationOf(parent.matrixWorld));
  across.applyQuaternion(parentTurn.invert());
  const angle = /thumb/i.test(bone.name) ? THUMB_CURL : FINGER_CURL;
  const position = new Vector3().setFromMatrixPosition(offset);
  offset.setPosition(0, 0, 0).premultiply(new Matrix4().makeRotationAxis(across, angle));
  offset.setPosition(position);
}

function rotationOf(matrix: Matrix4): Matrix4 {
  return new Matrix4().extractRotation(matrix);
}
