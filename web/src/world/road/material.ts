import { MeshStandardNodeMaterial, type DataTexture, type Node } from 'three/webgpu';
import {
  abs,
  attribute,
  color,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  normalWorldGeometry,
  normalize,
  positionView,
  positionWorld,
  sin,
  smoothstep,
  step,
  texture,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { Biome, RoadStyle } from '../biomes/biome';
import { earthColor, meadowColor, shade, slope, toView } from '../materials';
import type { WorldTextures } from '../textures';
import { CELL, CHIPPED_CELLS, PLAN_LANES } from './plan';
import { CRACKS_REACH, CRACKS_SPAN } from './textures';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** Metres one copy of each stone texture covers. Both divide a mesh's 240 m. */
const ASPHALT_SPAN = 1.2;
const GRAVEL_SPAN = 1.5;

/**
 * Share of a pixel that a line covers, its middle `distance` away. Exact for
 * lines thinner than a pixel too: they fade out where others would break up
 * and flicker.
 */
function line(distance: Float, halfWidth: Float | number): Float {
  const pixel = fwidth(distance).max(1e-4);
  const half = typeof halfWidth === 'number' ? float(halfWidth) : halfWidth;
  const end = (offset: Float) => distance.add(offset).clamp(half.negate(), half);
  return end(pixel.mul(0.5)).sub(end(pixel.mul(-0.5))).div(pixel) as unknown as Float;
}

/** 1 where `inside` is positive, 0 outside, one pixel in between. */
const area = (inside: Float): Float =>
  inside.div(fwidth(inside).max(1e-4)).add(0.5).clamp(0, 1) as unknown as Float;

/**
 * Tilts a normal by a height in metres that exists only in the shader. All that
 * lies on the road or is broken out of it goes through here at once.
 */
function raise(normal: Vec3, height: Float): Vec3 {
  const alongX = dFdx(positionView);
  const alongY = dFdy(positionView);
  const r1 = cross(alongY, normal);
  const r2 = cross(normal, alongX);
  const area = dot(alongX, r1);
  const gradient = r1.mul(dFdx(height)).add(r2.mul(dFdy(height))).mul(area.sign());
  return normalize(normal.mul(area.abs()).sub(gradient)) as unknown as Vec3;
}

/** Slopes in texture space as a tilt of the ground: x to the right, y ahead. */
function tilted(tilt: Vec2): Vec3 {
  const right = attribute<'vec2'>('right', 'vec2');
  const bump = vec3(
    right.x.mul(tilt.x).add(right.y.mul(tilt.y)),
    0,
    right.y.mul(tilt.x).sub(right.x.mul(tilt.y)),
  );
  return toView(normalize(normalWorldGeometry.add(bump)) as unknown as Vec3);
}

export function createAsphaltMaterial(
  textures: WorldTextures,
  /** See `packPlan`. */
  plan: DataTexture,
  dashPeriod: number,
  { halfWidth, cracks: cracking, gravel: gravelColors, earth }: RoadStyle,
  /** 0 a dry road, 1 one after rain. */
  damp: number,
): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ metalness: 0 });
  const side = uv().x;
  const across = abs(side);
  const along = uv().y;
  const road = attribute<'vec3'>('road', 'vec3');

  // --- What was done to this place, from the plan ---
  const inCell = fract(along.div(CELL)).mul(CELL);
  const cell = floor(along.div(CELL)).add(road.x.round());
  const lane = cell.mul(2).add(step(0, side)).toVar();
  const planRow = floor(lane.div(PLAN_LANES));
  const planColumn = lane.sub(planRow.mul(PLAN_LANES)).mul(2);
  const { width, height } = plan.image as { width: number; height: number };
  const entry = (offset: number) =>
    texture(plan, vec2(planColumn.add(offset + 0.5).div(width), planRow.add(0.5).div(height))).level(float(0));
  const extent = entry(0).toVar();
  const history = entry(1).toVar();
  const age = history.x;
  const shift = history.y;
  const kind = floor(history.z.add(1).div(4));
  const tone = history.z.sub(kind.mul(4));
  const flag = (value: number) => floor(history.w.add(0.5).div(value)).mod(2);
  const isSeam = flag(1);
  const isSealed = flag(2);

  // --- Textures. Their sizes have nothing in common, so no pattern repeats ---
  const at = vec2(side.add(shift.mul(9.7)), along);
  const stone = texture(textures.asphalt, at.div(ASPHALT_SPAN));
  const swell = texture(textures.swell, at.div(6));
  const fine = texture(textures.noise, at.div(2.4));
  const macro = texture(textures.noise, vec2(side.div(17).add(shift), along.div(30)));
  const streaks = texture(textures.noise, vec2(side.div(3.1).add(shift), along.div(24)));
  // Stones deflect a crack every few centimetres.
  const jagged = fine.xy.sub(0.5).mul(0.0045);
  const cracks = texture(
    textures.cracks,
    vec2(side.div(CRACKS_SPAN).add(shift), along.div(CRACKS_SPAN)).add(jagged),
  );
  const gravel = texture(textures.gravel, uv().div(GRAVEL_SPAN));
  const wander = streaks.g.sub(0.5);

  // Tyres polish two tracks per lane; between them, oil drips.
  const inLane = abs(across.sub(halfWidth / 2));
  const track = smoothstep(0.1, 0.45, abs(inLane.sub(0.72)).add(wander.mul(0.12))).oneMinus().toVar();
  const oil = smoothstep(0.05, 0.5, inLane.add(wander.mul(0.25))).oneMinus().mul(smoothstep(0.35, 0.7, streaks.g));

  // --- Repairs: a cut edge that wavers a little, sealed with tar ---
  const uneven = fine.g.sub(0.5).mul(0.05);
  const fromPatch = min(
    min(inCell.sub(extent.x), extent.y.sub(inCell)),
    min(across.sub(extent.z), extent.w.sub(across)),
  ).add(uneven).toVar();
  const isPatch = step(0.5, kind).mul(step(kind, 1.5));
  const patch = area(fromPatch).mul(isPatch).toVar();
  const patchRim = line(fromPatch.add(fine.r.sub(0.5).mul(0.03)), 0.022).mul(isPatch);

  // --- Cracks: the worse the road, the more of them show, and the wider ---
  const severity = age.mul(0.9)
    .add(macro.b.sub(0.5).mul(1.3))
    .add(wander.mul(0.4))
    .sub(patch.mul(0.75))
    .add((cracking - 1) * 0.7)
    .toVar();
  // Below a third of the usual cracks, those that are left close up as well.
  const gape = Math.min(cracking * 3, 1);
  const crackDistance = cracks.r.mul(CRACKS_REACH);
  const crackOpen = severity.sub(cracks.g.mul(0.75).add(0.12)).clamp(0, 0.6).toVar();
  const crack = line(crackDistance, crackOpen.mul(0.011 * gape)).mul(isSealed.oneMinus());
  const sealedCrack = line(
    crackDistance.add(uneven.mul(0.3)),
    smoothstep(0.02, 0.05, crackOpen).mul(0.019 * gape),
  ).mul(isSealed);
  const netOpen = severity.add(track.mul(0.22)).sub(cracks.a.mul(0.4).add(0.72)).clamp(0, 0.4);
  const net = line(cracks.b.mul(CRACKS_REACH), smoothstep(0, 0.05, netOpen).mul(netOpen.mul(0.008).add(0.0022)).mul(gape));
  // The joint between the two lanes, where one was laid against the other.
  const fromJoint = abs(side.sub(0.1).add(wander.mul(0.16)));
  const jointOpen = smoothstep(0.25, 0.7, severity);
  const joint = line(fromJoint, jointOpen.mul(isSealed.mul(0.016).add(0.004)).mul(gape));
  // Where one section ends and the next begins.
  const seam = line(inCell.sub(0.03).add(uneven.mul(0.7)), 0.028).mul(isSeam);

  const open = max(max(crack, net), joint.mul(isSealed.oneMinus())).toVar();
  const tar = max(max(sealedCrack, joint.mul(isSealed)), max(patchRim.mul(0.9), seam)).toVar();
  // Hot summers press the bitumen up between the stones, first where cars drive.
  const bleeding = smoothstep(0.62, 0.8, macro.g.mul(0.55).add(streaks.r.mul(0.25)).add(track.mul(0.16)).add(age.mul(0.1)))
    .mul(patch.oneMinus())
    .toVar();

  // --- Paint: thick enough to feel, worn off the tops of the stones first ---
  const pixel = fwidth(side).max(0.002);
  const lineRagged = fine.r.sub(0.5).mul(0.012);
  const centre = line(across.add(lineRagged), 0.06);
  const inDash = float(1.5).sub(abs(fract(road.y).sub(0.5)).mul(dashPeriod));
  const edgeLine = line(abs(across.sub(halfWidth - 0.27)).add(lineRagged), 0.058);
  const wear = macro.g.mul(0.5).add(streaks.r.mul(0.3)).add(fine.g.mul(0.35)).add(age.mul(0.32)).add(track.mul(0.05));
  const kept = smoothstep(-0.14, 0.14, mix(float(1.3), -0.12, smoothstep(0.55, 1.02, wear)).sub(stone.a));
  const paint = max(centre.mul(area(inDash.add(lineRagged))).mul(flag(4)), edgeLine.mul(flag(8)))
    .mul(kept)
    .mul(patch.oneMinus())
    .mul(open.oneMinus())
    .mul(tar.oneMinus())
    .toVar();

  // --- Edge: broken off, with loose stones from the shoulder lying about ---
  const crumble = fine.g.sub(0.5).mul(0.09).add(fine.r.sub(0.5).mul(0.035)).add(streaks.r.sub(0.5).mul(0.06));
  const past = across.sub(road.z).add(crumble).toVar();
  const broken = smoothstep(-0.07, 0, past).toVar();
  const strewn = smoothstep(-0.75, 0.02, past.add(macro.g.sub(0.5).mul(0.5)));
  const loose = smoothstep(0.05, 0.2, gravel.a.sub(mix(float(1.06), 0.34, strewn.mul(strewn)))).toVar();
  material.alphaToCoverage = true;
  material.opacityNode = area(past.negate());

  // --- Utility covers: an iron lid with a pattern of studs, in a ring of tar ---
  const isCover = step(1.5, kind);
  const fromCover = length(vec2(inCell.sub(extent.x.add(extent.y).mul(0.5)), across.sub(extent.z.add(extent.w).mul(0.5))));
  const radius = extent.y.sub(extent.x).mul(0.5);
  const lid = area(radius.sub(fromCover)).mul(isCover).toVar();
  const collar = area(radius.add(0.09).add(uneven).sub(fromCover)).mul(isCover).sub(lid).max(0);
  const lidGap = line(fromCover.sub(radius.sub(0.03)), 0.006).mul(isCover);
  const studs = fract(vec2(inCell, across).div(0.052)).sub(0.5).abs();
  const stud = smoothstep(0.22, 0.32, max(studs.x, studs.y)).oneMinus()
    .mul(step(fromCover, radius.sub(0.05)))
    .mul(smoothstep(0.004, 0.02, pixel).oneMinus());

  // --- Damp: stands in the low places, and the tops of the stones dry first ---
  const wet = damp > 0
    ? smoothstep(0.52, 0.74, swell.a.mul(0.45).add(macro.a.mul(0.3)).add(float(damp * 0.42)).sub(stone.a.mul(0.18)).sub(track.mul(0.05)))
      .mul(lid.oneMinus())
      .toVar()
    : float(0);

  // --- Colour ---
  const smooth = max(max(tar, bleeding.mul(0.75)), paint.mul(0.6)).toVar();
  const contrast = mix(float(0.5), 1.05, age).mul(smooth.oneMinus());
  const plain = mix(color(0x48494c), color(0x77746e), smoothstep(0, 1, age.add(macro.a.sub(0.5).mul(0.3))));
  // Whole stretches were sealed at one time, with stone from one pit. `isChipped` says the same.
  const pit = fract(sin(floor(cell.div(CHIPPED_CELLS)).mul(12.99).add(4.1)).mul(437.58));
  const laid = earth ? mix(plain, color(earth.chips).mul(age.mul(0.3).add(0.85)), step(pit, earth.chipped)) : plain;
  const patched = laid.mul(mix(float(0.58), 1.22, tone.mul(0.5).add(0.5)));
  // Pale chips are warm, dark ones bluish.
  const chip = mix(vec3(0.96, 0.99, 1.05), vec3(1.05, 1, 0.92), smoothstep(0.3, 0.8, stone.b));
  const dust = strewn.mul(fine.g).mul(0.65);
  const asphalt = mix(laid, patched, patch)
    .mul(stone.b.sub(0.5).mul(2).mul(contrast).add(1))
    .mul(chip)
    .mul(shade(fine.g, 0.22))
    .mul(shade(fine.r, 0.16))
    .mul(shade(swell.b, 0.24))
    .mul(shade(macro.b, 0.34))
    .mul(shade(streaks.g, 0.22))
    .mul(track.mul(age.sub(0.35)).mul(0.22).add(1))
    .mul(oil.mul(0.2).oneMinus());
  const dusty = mix(asphalt, color(earth?.dust ?? 0x94866f).mul(shade(gravel.b, 0.5)), dust);
  const black = mix(dusty, color(0x232324).mul(shade(fine.g, 0.5)), max(tar.mul(0.86), max(bleeding.mul(0.45), collar.mul(0.8))));
  const cracked = black.mul(open.mul(0.82).oneMinus()).mul(broken.mul(0.35).oneMinus());
  const chalk = color(0xc9c8c0).mul(shade(stone.b, 0.28)).mul(shade(streaks.g, 0.3)).mul(shade(fine.g, 0.2));
  const painted = mix(cracked, chalk, paint);
  const iron = mix(color(0x4a4541), color(0x6b625a), stud).mul(shade(fine.g, 0.5));
  const lidded = mix(painted, iron.mul(lidGap.mul(0.8).oneMinus()), lid);
  const pebbles = mix(color(gravelColors[1]), color(gravelColors[0]), macro.g).mul(shade(gravel.b, 0.9));
  material.colorNode = mix(lidded, pebbles, loose).mul(wet.mul(0.45).oneMinus());

  // --- Relief ---
  // Worn tops lie flat; tar, paint and water fill the grooves.
  const filled = max(smooth, max(lid, wet.mul(0.6)));
  const grain = mix(float(0.5), 0.95, age).mul(track.mul(0.35).oneMinus()).mul(filled.mul(0.9).oneMinus());
  const ruts = track.mul(0.02).mul(side.sign()).mul(across.sub(halfWidth / 2).sign().mul(inLane.sub(0.72).sign()));
  const surface = slope(stone).mul(grain)
    .add(slope(swell).mul(mix(float(0.28), 0.52, age).mul(filled.mul(0.7).oneMinus())))
    .add(vec2(ruts.add(broken.mul(side.sign()).mul(0.4)), 0));
  const tilt = mix(surface, slope(gravel).mul(0.9), loose) as unknown as Vec2;
  const above = paint.mul(0.0022)
    .add(tar.mul(0.0018))
    .add(patch.mul(tone.mul(0.0025).add(0.0015)))
    .add(stud.mul(lid).mul(0.003))
    .sub(open.mul(0.006))
    .sub(lidGap.mul(0.008)) as unknown as Float;
  material.normalNode = raise(tilted(tilt), above);

  const rough = float(0.94)
    .sub(track.mul(0.1))
    .sub(stone.a.mul(0.08))
    .sub(bleeding.mul(0.22))
    .sub(tar.mul(0.27))
    .sub(paint.mul(0.14))
    .sub(lid.mul(0.4));
  material.roughnessNode = mix(mix(rough, 1, max(loose, dust)), 0.3, wet).clamp(0.12, 1);
  material.metalnessNode = lid.mul(0.55);
  // Little of the sky reaches the bottom of a groove or a crack.
  material.aoNode = shade(stone.a, filled.oneMinus().mul(0.32) as unknown as Float).mul(open.mul(0.6).oneMinus()).clamp(0, 1);
  return material;
}

/** Gravel beside the asphalt, turning into grass. */
export function createShoulderMaterial(textures: WorldTextures, { road: { gravel: gravelColors, earth }, meadow }: Biome, treeline: number): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ metalness: 0, roughness: 1 });
  const side = uv().x;
  const across = abs(side);
  const at = positionWorld.xz;
  const road = attribute<'vec3'>('road', 'vec3');

  const gravel = texture(textures.gravel, uv().div(GRAVEL_SPAN));
  const turf = texture(textures.turf, at.div(3.3));
  const fine = texture(textures.noise, uv().div(2.4));
  const macro = texture(textures.noise, vec2(side.div(17), uv().y.div(30)));

  const past = across.sub(road.z).toVar();
  // Grass takes hold between the stones, not over them.
  const reach = past.add(macro.g.sub(0.5).mul(0.9)).add(fine.g.sub(0.5).mul(0.5)).sub(gravel.a.mul(0.16));
  const grown = smoothstep(0.3, 0.72, reach).toVar();

  const stones = mix(color(gravelColors[1]), color(gravelColors[0]).mul(0.93), macro.g).mul(shade(gravel.b, 0.95)).mul(shade(fine.g, 0.35));
  const grass = (earth ? earthColor(textures, earth.verge, at) : meadowColor(textures, meadow, treeline, positionWorld)).mul(shade(turf.b, 0.75));
  material.colorNode = mix(stones, grass, grown);

  const tilt = mix(slope(gravel).mul(0.9), slope(turf).mul(0.5), grown) as unknown as Vec2;
  material.normalNode = tilted(tilt);
  // The asphalt stands above it and keeps some light away.
  const inCorner = smoothstep(-0.04, 0.1, past).mul(0.55).add(0.45);
  material.aoNode = mix(shade(gravel.a, 0.45), shade(turf.b, 0.4), grown).mul(inCorner).clamp(0.2, 1);
  return material;
}
