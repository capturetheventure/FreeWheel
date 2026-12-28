import { BONES, type BoneName } from '../rig/pose';

/**
 * What common skeletons call each bone of the rig. Names are compared without
 * case, punctuation, or a `mixamorig` prefix. {S} stands for the side, spelled
 * any of the usual ways: Left/Right, .L/.R, _l/_r, before or after the name.
 */
const NAMES: Record<string, string[]> = {
  pelvis: ['hips', 'pelvis', 'hip'],
  abdomen: ['spine', 'spine01', 'abdomen', 'spine1'],
  chest: ['chest', 'upperchest', 'spine03', 'spine3', 'spine2', 'spine02', 'torso', 'spine1'],
  neck: ['neck', 'neck01', 'neck1'],
  head: ['head'],
  upperArm: ['{S}arm', '{S}upperarm', '{S}uparm'],
  forearm: ['{S}forearm', '{S}lowerarm', '{S}lowarm'],
  hand: ['{S}hand', '{S}wrist'],
  thigh: ['{S}upleg', '{S}upperleg', '{S}thigh'],
  shin: ['{S}leg', '{S}lowerleg', '{S}calf', '{S}shin'],
  foot: ['{S}foot', '{S}ankle'],
  toes: ['{S}toebase', '{S}toes', '{S}toe', '{S}ball'],
};

/** Rig bone to the name of a node in the file, for skeletons the table doesn't cover. */
export type BoneMap = Partial<Record<BoneName | 'toesL' | 'toesR', string>>;

/** Finds the file's name for each rig bone. Lists what is missing. */
export function matchBones(
  names: string[],
  given: BoneMap = {},
): { map: BoneMap; missing: BoneName[] } {
  const known = new Map(names.map((name) => [normalise(name), name]));
  const map: BoneMap = {};
  const used = new Set<string>(); // no node plays two parts
  for (const bone of [...BONES, 'toesL', 'toesR'] as const) {
    if (given[bone] !== undefined) {
      // The loader takes characters like ':' and '.' out of names; allow either.
      const wanted = known.get(normalise(given[bone]));
      if (wanted !== undefined) map[bone] = wanted;
      continue;
    }
    const side = /[LR]$/.exec(bone)?.[0];
    const candidates = NAMES[side ? bone.slice(0, -1) : bone]!;
    for (const candidate of candidates) {
      const spelled = side ? spellings(candidate.replace('{S}', ''), side) : [candidate];
      const found = spelled.map((s) => known.get(s)).find((name) => name !== undefined && !used.has(name));
      if (found !== undefined) {
        map[bone] = found;
        used.add(found);
        break;
      }
    }
  }
  return { map, missing: BONES.filter((bone) => map[bone] === undefined) };
}

function spellings(name: string, side: string): string[] {
  const long = side === 'L' ? 'left' : 'right';
  const short = side.toLowerCase();
  return [long + name, name + long, name + short, short + name, `${name}01${short}`];
}

function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/^(mixamorig\d*|def-|j_bip_c_|j_bip_)[^a-z0-9]?/, '').replace(/[^a-z0-9]/g, '');
}
