# A rider body from a file

`createRider({ scene, modelUrl: '/rider.glb' })` puts a rigged glTF body on the
bike in place of the one in `figure/`. No animation comes from the file: the
rig poses it, and the bike is fitted to its proportions. To try one, put it in
`web/public/` and open `/rider-studio.html?model=/rider.glb`.

## What the file needs

- glTF 2.0 or GLB, skinned, in a T or A pose with palms down, standing upright
  (+y up). Size and facing don't matter. Meshopt compression is supported;
  Draco and KTX2 are not.
- One bone for every row below. Extra bones (clavicles, twist bones, fingers,
  face) are fine and follow their parent; finger joints are bent once to close
  round the brake hoods.
- Under 1 MB, or the pre-commit hook rejects it. For the camera behind the
  rider, 10,000 to 20,000 triangles and one 1024 px texture are plenty.

| Rig bone            | Mixamo                | Unreal         | VRM / VRoid        | Blender-style  |
| ------------------- | --------------------- | -------------- | ------------------ | -------------- |
| `pelvis`            | Hips                  | pelvis         | J_Bip_C_Hips       | Hips           |
| `abdomen`           | Spine                 | spine_01       | J_Bip_C_Spine      | Abdomen        |
| `chest`             | Spine2                | spine_03       | J_Bip_C_Chest      | Torso          |
| `neck`              | Neck                  | neck_01        | J_Bip_C_Neck       | Neck           |
| `head`              | Head                  | head           | J_Bip_C_Head       | Head           |
| `upperArmL`         | LeftArm               | upperarm_l     | J_Bip_L_UpperArm   | UpperArm.L     |
| `forearmL`          | LeftForeArm           | lowerarm_l     | J_Bip_L_LowerArm   | LowerArm.L     |
| `handL`             | LeftHand              | hand_l         | J_Bip_L_Hand       | Wrist.L        |
| `thighL`            | LeftUpLeg             | thigh_l        | J_Bip_L_UpperLeg   | UpperLeg.L     |
| `shinL`             | LeftLeg               | calf_l         | J_Bip_L_LowerLeg   | LowerLeg.L     |
| `footL`             | LeftFoot              | foot_l         | J_Bip_L_Foot       | Foot.L         |
| `toesL` (optional)  | LeftToeBase           | ball_l         | J_Bip_L_ToeBase    | -              |

The right side is the same with R. `toes` gives the ball of the foot, which
goes over the pedal; without it an average foot is assumed.

For other names, pass `boneMap: { pelvis: 'Bip01 Pelvis', ... }`. If a bone
can't be found, the console lists the ones missing and the file's names, and
the built-in body keeps riding.

## Clothes

A material named after an entry of `Kit` (`jersey`, `shorts`, `socks`, `shoes`,
`gloves`, `skin`, `hair`, `helmet`) is tinted in that colour, and follows a change of kit. The built-in
helmet and glasses are added unless a node's name contains "helmet".
