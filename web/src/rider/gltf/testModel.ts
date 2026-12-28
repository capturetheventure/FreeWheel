import {
  Bone,
  BoxGeometry,
  Float32BufferAttribute,
  Group,
  MeshStandardMaterial,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Name, parent, joint position in centimetres (T pose, facing +z), half thickness. */
const BONES: [string, string | null, [number, number, number], number][] = [
  ['Hips', null, [0, 96, 0], 9],
  ['Spine', 'Hips', [0, 106, 0], 10],
  ['Spine1', 'Spine', [0, 118, 0], 10],
  ['Spine2', 'Spine1', [0, 130, 0], 11],
  ['Neck', 'Spine2', [0, 148, 0], 4],
  ['Head', 'Neck', [0, 158, 1], 7],
];
for (const [side, x] of [['Left', 1], ['Right', -1]] as const) {
  // Facing +z, the model's left is +x.
  BONES.push(
    [`${side}Shoulder`, 'Spine2', [5 * x, 143, 0], 3],
    [`${side}Arm`, `${side}Shoulder`, [17 * x, 143, 0], 4],
    [`${side}ForeArm`, `${side}Arm`, [46 * x, 143, 0], 3.2],
    [`${side}Hand`, `${side}ForeArm`, [72 * x, 143, 0], 2.6],
    [`${side}HandIndex1`, `${side}Hand`, [81 * x, 143, 2], 1.2],
    [`${side}HandIndex2`, `${side}HandIndex1`, [85 * x, 143, 2], 1.1],
    [`${side}UpLeg`, 'Hips', [9 * x, 92, 0], 6.5],
    [`${side}Leg`, `${side}UpLeg`, [9 * x, 50, 1], 5],
    [`${side}Foot`, `${side}Leg`, [9 * x, 8, -1], 3.5],
    [`${side}ToeBase`, `${side}Foot`, [9 * x, 2, 12], 3],
  );
}

/**
 * A boxy figure with the skeleton, units and names of a Mixamo export, for
 * testing the loader without shipping somebody's model.
 */
export function createTestModel(): Group {
  const byName = new Map<string, Bone>();
  const bones = BONES.map(([name, parent, position]) => {
    const bone = new Bone();
    bone.name = `mixamorig:${name}`;
    bone.position.set(...position);
    if (parent) {
      const from = BONES.find(([other]) => other === parent)![2];
      bone.position.sub(new Vector3(...from));
      byName.get(parent)!.add(bone);
    }
    byName.set(name, bone);
    return bone;
  });
  const boxes = BONES.map(([name, , position, half], index) => {
    const child = BONES.find(([, parent]) => parent === name && !name.endsWith('Shoulder'));
    const from = new Vector3(...position);
    const side = Math.sign(position[0]);
    const to = child
      ? new Vector3(...child[2])
      : from.clone().add(
          name === 'Head' ? new Vector3(0, 20, 0)
          : name.endsWith('ToeBase') ? new Vector3(0, 0, 7)
          : new Vector3(4 * side, 0, 0),
        );
    const size = to.clone().sub(from);
    const box = new BoxGeometry(
      Math.max(Math.abs(size.x), 2 * half), Math.max(Math.abs(size.y), 2 * half), Math.max(Math.abs(size.z), 2 * half),
      3, 3, 3,
    );
    const centre = from.add(to).multiplyScalar(0.5);
    // Keep the soles on the ground.
    if (name.endsWith('ToeBase') || name.endsWith('Foot')) centre.y = Math.max(centre.y, half);
    box.translate(centre.x, centre.y, centre.z);
    const count = box.getAttribute('position').count;
    box.setAttribute('skinIndex', new Uint16BufferAttribute(Array.from({ length: count }, () => [index, 0, 0, 0]).flat(), 4));
    box.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: count }, () => [1, 0, 0, 0]).flat(), 4));
    return box;
  });
  const material = new MeshStandardMaterial({ color: 0x777777, roughness: 0.7 });
  material.name = 'jersey';
  const mesh = new SkinnedMesh(mergeGeometries(boxes), material);
  mesh.name = 'Body';
  const model = new Group();
  model.scale.setScalar(0.01);
  model.add(bones[0]!, mesh);
  model.updateMatrixWorld(true);
  mesh.bind(new Skeleton(bones));
  return model;
}
