import { Color, Vector3, type Bone, type SkinnedMesh } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { DEFAULT_KIT } from '../kit';
import { fitBike, rad } from '../rig/bikeFit';
import { createPose, restInput, solvePose, type BoneName } from '../rig/pose';
import { matchBones } from './boneNames';
import { readGltfBody } from './gltfBody';
import { createTestModel } from './testModel';

describe('matchBones', () => {
  const skeletons: Record<string, string[]> = {
    Mixamo: ['mixamorigHips', 'mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2', 'mixamorigNeck', 'mixamorigHead',
      ...['Left', 'Right'].flatMap((s) => ['Shoulder', 'Arm', 'ForeArm', 'Hand', 'UpLeg', 'Leg', 'Foot', 'ToeBase'].map((b) => `mixamorig${s}${b}`))],
    Unreal: ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head',
      ...['l', 'r'].flatMap((s) => ['clavicle', 'upperarm', 'lowerarm', 'hand', 'thigh', 'calf', 'foot', 'ball'].map((b) => `${b}_${s}`))],
    VRoid: ['J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_Neck', 'J_Bip_C_Head',
      ...['L', 'R'].flatMap((s) => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot', 'ToeBase'].map((b) => `J_Bip_${s}_${b}`))],
    Blender: ['Hips', 'Abdomen', 'Torso', 'Neck', 'Head',
      ...['L', 'R'].flatMap((s) => ['Shoulder', 'UpperArm', 'LowerArm', 'Wrist', 'UpperLeg', 'LowerLeg', 'Foot'].map((b) => `${b}${s}`))],
  };
  for (const [kind, names] of Object.entries(skeletons)) {
    it(`knows ${kind} names`, () => {
      const { map, missing } = matchBones(names);
      expect(missing).toEqual([]);
      const used = Object.values(map);
      expect(new Set(used).size).toBe(used.length);
      expect(map.shinL).toMatch(/calf_l|left|LowerLegL|J_Bip_L_LowerLeg/i);
    });
  }

  it('takes a map for the rest, and says what is missing', () => {
    const { map, missing } = matchBones(['Bip01 Head', 'hips'], { head: 'Bip01.Head' });
    expect(map.head).toBe('Bip01 Head');
    expect(map.pelvis).toBe('hips');
    expect(missing).toContain('thighL');
    expect(missing).not.toContain('head');
  });
});

describe('a rigged body from a file', () => {
  const body = readGltfBody(createTestModel(), 1.75, 1);
  const { measurements } = body;

  it('is measured in metres at the height asked for', () => {
    const scale = 1.75 / 1.78; // the test model is 178 cm
    expect(measurements.thigh).toBeCloseTo(0.42 * scale, 2);
    expect(measurements.upperArm).toBeCloseTo(0.29 * scale, 3);
    expect(measurements.ankleBack).toBeCloseTo(0.13 * scale, 3);
    expect(measurements.ankleUp).toBeCloseTo(0.08 * scale, 3);
    expect(measurements.hipHalf).toBeCloseTo(0.09 * scale, 3);
  });

  it('puts each bone where the pose says, all through the pedal stroke', () => {
    const fit = fitBike(measurements);
    const figure = body.createFigure(DEFAULT_KIT);
    const mesh = figure.object.children[0] as SkinnedMesh;
    const place = (name: string) =>
      new Vector3().setFromMatrixPosition(
        mesh.skeleton.bones.find((bone: Bone) => bone.name === `mixamorig:${name}`)!.matrixWorld,
      );
    const pose = createPose();
    for (let degree = 0; degree < 360; degree += 15) {
      const phaseR = rad(degree);
      solvePose(measurements, fit, { ...restInput(), phaseR, phaseL: phaseR + Math.PI }, pose);
      figure.apply(pose);
      const pairs: [string, BoneName][] = [
        ['LeftUpLeg', 'thighL'], ['LeftLeg', 'shinL'], ['LeftFoot', 'footL'],
        ['RightLeg', 'shinR'], ['RightFoot', 'footR'], ['RightForeArm', 'forearmR'],
        ['LeftHand', 'handL'], ['Head', 'head'],
      ];
      for (const [theirs, ours] of pairs) {
        expect(place(theirs).distanceTo(pose[ours].position), theirs).toBeLessThan(1e-6);
      }
      // The ball of the foot is over the pedal, though no rig bone moves the toes.
      const axle = fit.crank.clone();
      axle.y += Math.cos(phaseR) * fit.crankLength;
      axle.z -= Math.sin(phaseR) * fit.crankLength;
      const toes = place('RightToeBase');
      expect(toes.z).toBeCloseTo(axle.z, 1);
      expect(toes.y - axle.y).toBeGreaterThan(0);
      expect(toes.y - axle.y).toBeLessThan(0.06);
    }
    // Riding forward (-z) with the head up, its left on the left.
    expect(place('Head').z).toBeLessThan(place('Hips').z);
    expect(place('LeftHand').x).toBeLessThan(0);
    // Fingers close downward round the hood.
    expect(place('RightHandIndex2').y).toBeLessThan(place('RightHand').y);
    expect(((mesh.material as unknown as { color: Color }).color).getHex()).toBe(DEFAULT_KIT.jersey);
    figure.dispose();
  });

  it('says what is wrong with a model it cannot use', () => {
    const model = createTestModel();
    model.traverse((node) => {
      if (node.name.endsWith('LeftLeg')) node.name = 'Tentacle';
    });
    expect(() => readGltfBody(model, 1.8, 1)).toThrow(/shinL.*Tentacle/s);
  });
});
