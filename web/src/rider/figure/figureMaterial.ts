import { Color, MeshPhysicalNodeMaterial, Vector4, type Node } from 'three/webgpu';
import {
  atan,
  attribute,
  cross,
  dFdx,
  dFdy,
  dot,
  float,
  mix,
  normalViewGeometry,
  positionGeometry,
  positionView,
  sign,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { JERSEY_DESIGNS, type Kit, type KitColours } from '../kit';
import { VENTS } from './anatomy';
import { clothTextures, FOLD_TILE, KNIT_TILE, STEEPEST } from './cloth';
import { PART } from './figureGeometry';
import { GIRTH } from './tailoring';

type Float = Node<'float'>;
type Rgb = Node<'vec3'>;

export interface FigureMaterials {
  /** In the order of the mesh's groups: body and clothes, then everything else. */
  materials: MeshPhysicalNodeMaterial[];
  /** How far each thigh is raised, 0 stretched out, 1 up against the belly. */
  hips: { left: { value: number }; right: { value: number } };
  /** Another kit from the next frame on. It only changes numbers: no shader is made anew. */
  wear(kit: Kit): void;
}

/**
 * What one rider looks like, told apart by the mesh's attributes (see
 * `buildFigure`). Two materials, so that no pixel pays for the other's detail.
 */
export function createFigureMaterials(kit: Kit): FigureMaterials {
  const hips = { left: uniform(0), right: uniform(0) };
  const colours = {
    jersey: uniform(new Color()),
    jerseyAccent: uniform(new Color()),
    shorts: uniform(new Color()),
    socks: uniform(new Color()),
    shoes: uniform(new Color()),
    gloves: uniform(new Color()),
    helmet: uniform(new Color()),
    skin: uniform(new Color()),
    hair: uniform(new Color()),
  } satisfies Partial<Record<keyof KitColours, unknown>>;
  const names = Object.keys(colours) as (keyof typeof colours)[];
  const design = uniform(new Vector4());
  const wear = (next: Kit) => {
    for (const name of names) colours[name].value.set(next[name]);
    design.value.fromArray(JERSEY_DESIGNS.map((one) => (one === next.design ? 1 : 0)));
  };
  wear(kit);
  const dyes = Object.fromEntries(names.map((name) => [name, colours[name].rgb])) as Dyes;
  return { materials: [createBodyMaterial(dyes, design, hips), createGearMaterial(dyes)], hips, wear };
}

type Dyes = Record<Exclude<keyof KitColours, 'frame' | 'frameAccent' | 'tyreWall'>, Rgb>;

/** What both materials read from the mesh, and how they draw on it. */
function drawing() {
  const part = attribute<'vec2'>('part', 'vec2');
  const cloth = attribute<'vec3'>('cloth', 'vec3');
  const weave = attribute<'vec4'>('weave', 'vec4');
  const fold = attribute<'vec4'>('fold', 'vec4');
  const px = dFdx(positionView).toVar();
  const py = dFdy(positionView).toVar();
  /** Size of a pixel on the surface. Every field is in metres, so one does for all. */
  const pixel = px.length().max(py.length()).clamp(1e-5, 0.02).toVar();

  // Height is gathered as its slope along each of the attributes it is drawn with.
  let alongU: Float = float(0);
  let alongV: Float = float(0);
  let alongCloth: Rgb = vec3(0);
  /** Ways a height can change: over `weave.x`, over `weave.y` or over `cloth`. */
  const over = {
    u: (slope: Float) => void (alongU = alongU.add(slope)),
    v: (slope: Float) => void (alongV = alongV.add(slope)),
    jersey: (slope: Float) => void (alongCloth = alongCloth.add(vec3(slope, 0, 0))),
    shorts: (slope: Float) => void (alongCloth = alongCloth.add(vec3(0, slope, 0))),
    socks: (slope: Float) => void (alongCloth = alongCloth.add(vec3(0, 0, slope))),
  };
  type Way = (slope: Float) => void;

  return {
    part, cloth, weave, fold, over,
    is: (which: number): Float => part.x.sub(which).abs().lessThan(0.5).select(float(1), float(0)),
    /** 1 where a signed distance is positive, over about a pixel. */
    inside: (field: Float): Float => smoothstep(pixel.negate(), pixel, field),
    /** 1 along a line `half` metres to either side of where `field` is zero. */
    line: (field: Float, half: number): Float => {
      // Thinner than a pixel, it gets fainter instead of breaking up.
      const width = pixel.max(half);
      return smoothstep(width, width.mul(0.4), field.abs()).mul(float(half).div(width));
    },
    /** A groove (or with a negative depth, a ridge) where `field` is zero. */
    groove: (way: Way, field: Float, half: number, depth: number, where: Float) => {
      const width = pixel.max(half);
      const x = field.div(width);
      way(x.mul(x.mul(x).negate().exp()).mul(2 * depth * half).div(width.mul(width)).mul(where));
    },
    /** An edge where the cloth gets `height` thicker as `field` turns positive. */
    step: (way: Way, field: Float, height: number, where: Float) => {
      const width = pixel.max(0.0012);
      const x = field.div(width);
      way(x.mul(x).negate().exp().mul(height * 0.56).div(width).mul(where));
    },
    /** The surface with all that height on it, and folds if there are any. */
    relief: (folds?: { across: Float; along: Float }) => {
      const climb = (d: (of: Node<'vec4'>) => Node<'vec4'>): Float => {
        const change = d(weave);
        let sum: Float = change.x.mul(alongU).add(change.y.mul(alongV));
        if (folds) {
          const f = d(fold);
          sum = sum.add(f.x.mul(folds.across)).add(f.y.mul(folds.along));
        }
        return sum;
      };
      const climbX = climb((of) => dFdx(of)).add(dot(dFdx(cloth), alongCloth));
      const climbY = climb((of) => dFdy(of)).add(dot(dFdy(cloth), alongCloth));
      const normal = normalViewGeometry;
      const r1 = cross(py, normal);
      const r2 = cross(normal, px);
      const det = dot(px, r1);
      const slope = r1.mul(climbX).add(r2.mul(climbY)).mul(sign(det)).div(det.abs().max(1e-12));
      // Edge-on, where a pixel spans many threads, slopes lose their meaning.
      return normal.sub(slope.div(slope.length().mul(0.8).add(1))).normalize();
    },
  };
}

/** A byte of a pattern as the slope it stands for. */
const slopeOf = (byte: Float): Float => byte.mul(255 / 127).sub(1).mul(STEEPEST);

/** Skin is neither one colour nor evenly smooth: redder where blood is near, blotched all over. */
function skinOf(dyes: Dyes, blood: Float, clouds: Float) {
  const base = dyes.skin;
  return {
    skin: mix(base, base.mul(vec3(1.12, 0.68, 0.62)), blood.mul(0.7)).mul(clouds.mul(0.36).add(0.8)),
    skinRough: float(0.68).sub(clouds.mul(0.24)),
  };
}

/**
 * Trunk, arms and legs with jersey, shorts and socks.
 *
 * Cloth differs from plastic in how it takes light: next to no highlight, a
 * soft glow at grazing angles from the fibres that stand off it, and a surface
 * that is never level, being knitted, sewn and creased.
 */
function createBodyMaterial(
  dyes: Dyes,
  design: Node<'vec4'>,
  hips: { left: Float; right: Float },
): MeshPhysicalNodeMaterial {
  const { part, cloth, weave, fold, over, is, inside, line, groove, step, relief } = drawing();
  const patterns = clothTextures();

  const onTrunk = is(PART.trunk);
  const onArm = is(PART.arm);
  const onLeg = is(PART.leg);
  const onJersey = inside(cloth.x).toVar();
  const onShorts = inside(cloth.y).mul(onJersey.oneMinus());
  const onSocks = inside(cloth.z).toVar();
  const covered = onJersey.max(inside(cloth.y)).max(onSocks);

  // --- Folds, deeper over a raised thigh ---
  const raised = positionGeometry.x.greaterThan(0).select(hips.right, hips.left);
  const depth = fold.z.add(fold.w.mul(raised)).mul(covered).toVar();
  const folds = texture(patterns.folds, fold.xy.div(FOLD_TILE)).toVar();
  const valley = folds.z.oneMinus().mul(depth.min(1));

  // --- How the clothes are cut ---
  const round = weave.x.abs();
  // Panels of open mesh from the armpits to the hips, and under the arms.
  const flank = weave.y.mul(0.075).add(0.02).min(0.05).sub(round.sub(GIRTH.trunk * 1.66).abs());
  const underarm = round.sub(GIRTH.arm * 2.15);
  // The seam round the armhole runs through plain cloth.
  const meshField = mix(flank, underarm, onArm).min(weave.w.abs().sub(0.013));
  const isMesh = inside(meshField).mul(onJersey).mul(onLeg.oneMinus()).toVar();
  const sleeveSeam = weave.w;
  const zip = round.sub(GIRTH.trunk * Math.PI);
  const isZip = line(zip, 0.0032).mul(onTrunk).mul(onJersey);
  // Three pockets across the back, sewn on below their hem.
  const pocketTop = float(0.152).sub(weave.y).add(round.mul(0.09));
  const pocketSide = float(0.104).sub(round);
  const pocket = pocketTop.min(pocketSide);
  const onPockets = inside(pocketTop.add(0.004)).mul(inside(pocketSide.add(0.004))).mul(onTrunk).mul(onJersey).toVar();
  const between = round.sub(0.036);
  // The bib's straps come up from the hips and draw together to the neck.
  const strapSide = round.sub(weave.y.sub(0.16).mul(-0.13).add(0.07));
  const onStraps = onTrunk.mul(onJersey).mul(smoothstep(0.15, 0.2, weave.y)).mul(smoothstep(0.47, 0.42, weave.y));
  // Shorts: a panel down the outer side, a seam behind, a band that grips.
  const legPanel = round.sub(0.05).max(float(0.1).sub(weave.y));
  const onLegs = onLeg.mul(onShorts);
  const grip = float(0.021).sub(cloth.y);
  const trunkJersey = onTrunk.mul(onJersey);

  const plainCut = onJersey.mul(onLeg.oneMinus()).toVar();
  // Round the body, `round` grows away from the middle on both sides.
  const outward = sign(weave.x).toVar();
  const overRound = (slope: Float) => over.u(slope.mul(outward));
  groove(overRound, zip, 0.0045, -0.0016, trunkJersey);
  step((slope) => over.v(slope.negate()), pocketTop, 0.0021, trunkJersey.mul(inside(pocketSide)));
  step((slope) => overRound(slope.negate()), pocketSide, 0.0021, trunkJersey.mul(inside(pocketTop)));
  groove(overRound, between, 0.0016, 0.0012, onPockets);
  groove(overRound, strapSide, 0.012, -0.0012, onStraps);
  groove(over.jersey, cloth.x.sub(0.013), 0.0012, 0.0007, onJersey);
  step(over.jersey, cloth.x.sub(0.001), 0.0012, float(1));
  groove(over.u, weave.x, 0.0014, 0.0009, onTrunk.mul(onShorts));
  step((slope) => over.shorts(slope.negate()), grip, 0.0007, onLegs);
  step(over.shorts, cloth.y.sub(0.001), 0.001, onLeg.mul(onJersey.oneMinus()));
  step(over.socks, cloth.z.sub(0.001), 0.0014, onLeg);

  // --- Knit: open on the mesh, fine on the rest, next to nothing on lycra ---
  const knit = texture(patterns.knit, weave.xy.div(KNIT_TILE)).toVar();
  const open = mix(float(0.42), float(1.15), isMesh).mul(onJersey)
    .add(onShorts.mul(0.16)).add(onSocks.mul(0.75)).toVar();
  over.u(slopeOf(knit.x).mul(open));
  over.v(slopeOf(knit.y).mul(open));

  // Cloth is never one even tone; nor is skin.
  const clouds = texture(patterns.folds, weave.xy.mul(3.7)).w.toVar();

  // --- Skin ---
  const { skin: bare, skinRough } = skinOf(dyes, fold.z.clamp(0, 1), clouds);
  // Veins run down the lower arms and legs, a little raised and a little blue.
  const veins = texture(patterns.folds, vec2(weave.y.mul(1.5), weave.x.mul(3.4).add(weave.y.mul(0.5)))).toVar();
  const lean = is(PART.arm).max(onLeg.mul(smoothstep(0.08, 0.16, weave.y))).mul(covered.oneMinus()).mul(fold.z.mul(1.6).saturate().oneMinus()).toVar();
  const vein = smoothstep(0.35, 0.85, veins.z).mul(clouds).mul(lean).toVar();
  over.u(slopeOf(veins.y).mul(clouds).mul(lean).mul(0.11));
  // Corners between muscles are darker and redder: light that gets there came through skin.
  const hollow = smoothstep(1, 0.55, weave.z).mul(covered.oneMinus());
  // Just beside a hem lies its shadow.
  const skin = mix(bare, bare.mul(vec3(0.8, 0.86, 0.95)), vein.mul(0.4))
    .mul(mix(vec3(1), vec3(0.78, 0.6, 0.52), hollow))
    .mul(smoothstep(-0.007, 0, cloth.x.max(cloth.y).max(cloth.z)).mul(0.4).oneMinus());

  // --- The jersey's design, one of `JERSEY_DESIGNS` ---
  // Height above a level line round the chest: the cloth itself hangs lower in front.
  const up = weave.y.sub(0.383).add(smoothstep(0.1, 0.34, round).mul(0.049)).toVar();
  const hoop = up.sub(up.div(0.06).add(0.5).floor().clamp(-2, 1).mul(0.06));
  const designs = vec4(
    float(0.026).sub(up.abs()),
    float(0.0125).sub(hoop.abs()),
    float(0.027).sub(up.add(0.13).sub(round.mul(0.55)).abs().mul(0.88)),
    // Up to the seam of the sleeve, whichever side of it a triangle belongs to.
    up.sub(0.03).min(weave.w.negate()),
  );
  const onSleeve = mix(float(-1), weave.w.negate(), design.w);
  const accented = part.y.max(mix(mix(float(-1), onSleeve, onArm), dot(designs, design), onTrunk)).toVar();
  const second = inside(accented);

  // --- Colours of the kit ---
  const main = dyes.jersey;
  const accent = dyes.jerseyAccent;
  const dark = main.mul(0.24).add(0.004);
  // A thin line runs beside each band, cuff and collar.
  // Hoops lie too close together for it.
  const piping = inside(float(0.0028).sub(mix(accented, part.y, design.y).add(0.0105).abs()));
  let jersey: Rgb = mix(main, dark, isMesh);
  jersey = mix(jersey, accent, second.max(piping));
  jersey = mix(jersey, vec3(0.012), isZip);
  const stitched = line(meshField, 0.0011).max(line(sleeveSeam, 0.0011)).mul(plainCut)
    .max(line(cloth.x.sub(0.013), 0.0008))
    .max(line(pocket, 0.0022).mul(onPockets)).max(line(between, 0.0014).mul(onPockets));
  jersey = jersey.mul(stitched.mul(0.42).oneMinus());

  const plain = dyes.shorts;
  let shorts: Rgb = mix(plain, plain.mul(1.7).add(0.006), inside(legPanel).oneMinus().mul(onLeg));
  shorts = mix(shorts, main.mul(0.8), inside(grip).mul(onLegs));
  shorts = shorts.mul(line(legPanel, 0.0011).mul(onLegs).mul(0.4).oneMinus());

  const ring = float(0.0028).sub(cloth.z.sub(0.0115).abs()).max(float(0.0014).sub(cloth.z.sub(0.0205).abs()));
  const socks = mix(dyes.socks, accent, inside(ring));

  let worn: Rgb = mix(socks, shorts, onShorts);
  worn = mix(worn, jersey, onJersey);
  const thread = float(1).sub(knit.z.oneMinus().mul(open).mul(0.42));
  worn = worn.mul(thread).mul(clouds.mul(0.16).add(0.93)).mul(valley.mul(0.5).oneMinus());

  // --- Light that doesn't get into the corners ---
  // A raised thigh closes the corner between it and the belly further.
  const sky = weave.z.mul(fold.w.mul(raised).mul(covered).mul(0.45).oneMinus()).toVar();

  const material = new MeshPhysicalNodeMaterial();
  material.name = 'rider';
  material.colorNode = mix(skin, worn, covered).mul(mix(float(1), sky, 0.45));
  material.roughnessNode = mix(skinRough, mix(float(0.92), float(0.66), onShorts), covered);
  material.metalnessNode = float(0);
  material.specularIntensityNode = mix(float(0.7), mix(float(0.3), float(0.55), onShorts), covered)
    .mul(mix(float(0.35), float(1), sky));
  // Skin lets a little light through where it curves away: a soft red at grazing angles.
  const glow = mix(skin.mul(vec3(0.34, 0.15, 0.1)), mix(worn.mul(0.55).add(0.045), vec3(0.03), onShorts), covered);
  material.sheenNode = glow.mul(sky);
  material.sheenRoughnessNode = float(0.55);
  material.normalNode = relief({
    across: slopeOf(folds.x).mul(1.5).mul(depth),
    along: slopeOf(folds.y).mul(1.5).mul(depth),
  });
  material.aoNode = sky;
  return material;
}

/** Head, helmet, glasses, gloves and shoes. */
function createGearMaterial(dyes: Dyes): MeshPhysicalNodeMaterial {
  const { part, cloth, weave, fold, over, is, inside, line, relief } = drawing();
  const patterns = clothTextures();
  const second = inside(part.y).toVar();
  const main = dyes.jersey;
  const clouds = texture(patterns.folds, weave.xy.mul(3.7)).w.toVar();
  const blood = fold.z.clamp(0, 1);
  const { skin, skinRough } = skinOf(dyes, blood, clouds);

  let rgb: Rgb = vec3(0);
  let rough: Float = float(0.6);
  let shine: Float = float(1);
  const wear = (which: number, c: Rgb, r: Float, s: Float = float(1)) => {
    const here = is(which);
    rgb = mix(rgb, c, here);
    rough = mix(rough, r, here);
    shine = mix(shine, s, here);
  };
  const strands = texture(patterns.folds, vec2(cloth.y.mul(2.2), cloth.x.add(cloth.z).mul(16))).z;
  const side = cloth.x.abs();
  const jaw = smoothstep(0.022, -0.002, cloth.y.sub(side.mul(0.25))).mul(smoothstep(0, 0.03, cloth.z));
  const lips = smoothstep(0.0105, 0.006, cloth.y.add(0.0125).abs().add(side.mul(side).mul(13))).mul(smoothstep(0.078, 0.083, cloth.z));
  const stubble = jaw.mul(lips.oneMinus()).mul(clouds.mul(0.5).add(0.6));
  // Between the lips, in the nostrils and in the bowl of the ear it is dark.
  const mouth = line(cloth.y.add(0.0124).add(side.mul(side).mul(1.5)), 0.0012).mul(smoothstep(0.024, 0.018, side)).mul(smoothstep(0.07, 0.078, cloth.z));
  const nostril = smoothstep(0.0042, 0.002, vec2(side.sub(0.0065), cloth.z.sub(0.1015).mul(0.6)).length()).mul(smoothstep(0.0125, 0.0105, cloth.y)).mul(smoothstep(0.004, 0.007, cloth.y));
  const ear = smoothstep(0.013, 0.004, vec2(cloth.y.sub(0.027).mul(0.75), cloth.z.sub(0.001)).length()).mul(smoothstep(0.07, 0.074, side));
  const face = mix(mix(skin, skin.mul(vec3(0.7, 0.73, 0.78)), stubble.mul(0.6)), skin.mul(vec3(0.9, 0.76, 0.74)), lips)
    .mul(mouth.mul(0.7).max(nostril.mul(0.7)).max(ear.mul(0.5)).oneMinus());
  wear(PART.head, mix(face, dyes.hair.mul(strands.mul(0.9).add(0.55)), second),
    mix(skinRough, float(0.7), second), float(0.7));

  // The shell is in two pieces, with a coloured stripe low on its sides.
  const vents = ventField(cloth);
  const brim = part.y.negate();
  const vent = inside(vents);
  const lip = smoothstep(-0.0035, 0, vents).mul(vent.oneMinus());
  const stripe = inside(float(0.0035).sub(brim.sub(0.0165).abs()));
  const shell = mix(dyes.helmet, main, stripe).mul(lip.mul(0.3).oneMinus())
    .mul(line(brim.sub(0.0235), 0.0009).mul(0.6).oneMinus());
  const hollow = second.max(vent);
  wear(PART.helmet, mix(shell, vec3(0.012), hollow), mix(float(0.3), float(0.9), hollow));

  // The upper wraps over from the inside; wires run from the dials; the toe is open mesh.
  const outside = cloth.x;
  const lap = outside.sub(0.004).add(cloth.y.mul(0.06));
  const above = smoothstep(-0.056, -0.05, cloth.z);
  const forward = smoothstep(0.03, 0.04, cloth.y).mul(smoothstep(0.128, 0.118, cloth.y));
  const wires = line(cloth.y.sub(0.052).sub(outside.mul(0.25)), 0.0009).max(line(cloth.y.sub(0.089).sub(outside.mul(0.25)), 0.0009))
    .mul(smoothstep(-0.022, -0.016, outside)).mul(smoothstep(0.024, 0.018, outside));
  const airy = smoothstep(0.118, 0.13, cloth.y).max(inside(float(0.012).sub(cloth.y.sub(0.06).abs())).mul(smoothstep(-0.02, -0.028, cloth.z)));
  const heel = inside(float(0.012).sub(cloth.x.abs())).mul(smoothstep(-0.05, -0.054, cloth.y));
  const marks = line(lap, 0.0009).mul(forward).mul(above).mul(0.5).max(wires.mul(above).mul(0.75))
    .max(line(cloth.y.sub(0.124).add(cloth.z.mul(0.5)).sub(0.03), 0.0008).mul(0.35));
  const pores = texture(patterns.knit, vec2(cloth.x.add(cloth.z.mul(0.7)), cloth.y).div(KNIT_TILE * 1.4)).z;
  const upper = mix(dyes.shoes, vec3(0.03), heel).mul(marks.oneMinus())
    .mul(pores.oneMinus().mul(airy).mul(0.45).oneMinus())
    .mul(smoothstep(-0.06, -0.073, cloth.z).mul(0.25).oneMinus());
  wear(PART.shoe, mix(upper, vec3(0.018), second), mix(float(0.5), float(0.3), second));

  // Gloves end at the middle joint of the fingers.
  const knuckles = inside(float(0.0022).sub(cloth.y.sub(0.052).abs())).mul(smoothstep(0, 0.006, cloth.z));
  const wristband = inside(cloth.y.add(0.023).negate());
  const knit = texture(patterns.knit, weave.xy.div(KNIT_TILE)).toVar();
  const open = is(PART.glove).mul(second.oneMinus()).mul(0.5).toVar();
  over.u(slopeOf(knit.x).mul(open));
  over.v(slopeOf(knit.y).mul(open));
  const thread = float(1).sub(knit.z.oneMinus().mul(open).mul(0.42));
  const glove = mix(dyes.gloves.mul(clouds.mul(0.5).add(0.8)), main, knuckles.max(wristband).mul(0.9)).mul(thread);
  wear(PART.glove, mix(glove, skin, second), mix(float(0.88), skinRough, second), mix(float(0.35), float(0.7), second));

  wear(PART.dark, vec3(0.02), float(0.6), float(0.6));
  wear(PART.lens, vec3(0.13, 0.075, 0.11), float(0.1));

  const material = new MeshPhysicalNodeMaterial();
  material.name = 'rider gear';
  material.colorNode = rgb.mul(mix(float(1), weave.z, 0.45));
  material.roughnessNode = rough;
  material.metalnessNode = is(PART.lens).mul(0.75);
  material.specularIntensityNode = shine.mul(mix(float(0.35), float(1), weave.z));
  material.normalNode = relief();
  material.aoNode = weave.z;
  return material;
}

/** The same shape as `helmetVent` in anatomy.ts, for a point on the head. */
function ventField(p: Node<'vec3'>): Float {
  const { channels, spans, centre, radius, taper } = VENTS;
  const angle = atan(p.z.sub(centre.z), p.y.sub(centre.y));
  const spread = float(1).sub(angle.negate().max(0).mul(taper));
  let across: Float = float(-1);
  for (const { x, half } of channels) {
    across = across.max(float(half).sub(p.x.abs().sub(spread.mul(x)).abs()));
  }
  let along: Float = float(-1);
  for (const [from, to] of spans) {
    along = along.max(angle.sub(from).min(float(to).sub(angle)).mul(radius));
  }
  return across.min(along);
}
