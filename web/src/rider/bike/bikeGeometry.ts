import { atOnce } from '../../world/slices';
import { Matrix4, Vector3, type BufferGeometry } from 'three/webgpu';
import {
  at,
  curve,
  gear,
  lathe,
  mirror,
  PartBuilder,
  rod,
  sweep,
  transform,
  type Shape,
  type Surface,
} from '../mesh/builder';
import { CHAINRINGS, GEARS, JOCKEY_TEETH, SPROCKETS, type Gear } from '../rig/drivetrain';
import { PEDAL_OUT, WHEEL_RADIUS, type BikeFit } from '../rig/bikeFit';
import { beltPath, pitchRadius } from './chain';

/** The bike's moving parts, parents before children. */
export const BIKE_BONES = [
  'frame', 'steerer', 'frontWheel', 'rearWheel', 'cassette', 'cranks', 'pedalR', 'pedalL',
  'mech', 'cage', 'guide', 'tension',
] as const;
export type BikeBone = (typeof BIKE_BONES)[number];

/** From the bike's middle to the chain on the big ring; the small ring is inboard. */
const CHAIN_LINE = 0.0465;
const COG_SPACING = 0.0038;
const SPOKES = { front: 20, rear: 24 };

const CARBON: Surface = { color: 0x16171a, roughness: 0.42 };
const RUBBER: Surface = { color: 0x202021, roughness: 0.9 };
const SIDEWALL: Surface = { color: 0xffffff, roughness: 0.85, paint: 3 };
const TAPE: Surface = { color: 0x232325, roughness: 0.88 };
const STEEL: Surface = { color: 0xb4b8be, roughness: 0.28, metalness: 1 };
const DARK_METAL: Surface = { color: 0x7d8188, roughness: 0.36, metalness: 1 };
const BLACK: Surface = { color: 0x101113, roughness: 0.5 };
const PAINT: Surface = { color: 0xffffff, roughness: 0.26, paint: 1 };
const ACCENT: Surface = { color: 0xffffff, roughness: 0.3, paint: 2 };

const RIM_INNER = 0.273;
const RIM_OUTER = 0.316;

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const mix = (a: Vector3, b: Vector3, t: number) => a.clone().lerp(b, t);
const line = (a: Vector3, b: Vector3, n: number) =>
  Array.from({ length: n + 1 }, (_, i) => mix(a, b, i / n));

export interface BikeModel {
  geometry: BufferGeometry;
  /** The chain in each of `GEARS`: a closed line and its number of links. */
  chains: { points: Vector3[]; links: number }[];
}

/**
 * A road bike around the given fit, in bike space, with the steering straight
 * and the right crank up.
 */
export function buildBike(fit: BikeFit): BikeModel {
  return atOnce(buildingBike(fit));
}

/** The same, as work that can be interrupted. */
export function* buildingBike(fit: BikeFit): Generator<void, BikeModel> {
  const parts = new PartBuilder();
  const add = (bone: BikeBone, surface: Surface, ...shapes: Shape[]) => {
    for (const shape of shapes) parts.add(shape, BIKE_BONES.indexOf(bone), surface);
  };
  const both = (shape: Shape): [Shape, Shape] => [shape, mirror(shape)];

  frame(fit, add, both);
  yield;
  cockpit(fit, add, both);
  yield;
  saddle(fit, add, both);
  yield;
  wheel(fit.frontHub, 'frontWheel', 0.05, add);
  yield;
  wheel(fit.rearHub, 'rearWheel', 0.066, add);
  yield;
  drivetrain(fit, add);
  yield;
  bottle(fit, add);
  yield;
  const geometry = parts.build(openness(fit));
  const chains: BikeModel['chains'] = [];
  for (const gear of GEARS) {
    yield;
    chains.push(chainLine(fit, gear));
  }
  return { geometry, chains };
}

/** Darker where the rider or the bike itself covers it: saddle, hoods, bottom bracket. */
function openness({ saddle: s, hood, crank }: BikeFit) {
  const still = [BIKE_BONES.indexOf('frame'), BIKE_BONES.indexOf('steerer')];
  const near = (dx: number, dy: number, dz: number, r: number) =>
    Math.exp(-(dx * dx + dy * dy + dz * dz) / (r * r));
  return (x: number, y: number, z: number, bone: number) => {
    if (!still.includes(bone)) return 1;
    const side = Math.abs(x);
    const hidden =
      0.8 * near(Math.max(side - 0.04, 0), y - s.y, Math.max(Math.abs(z - s.z) - 0.05, 0), 0.045) +
      0.65 * near(side - hood.x, y - hood.y, z - hood.z - 0.01, 0.05) +
      0.5 * near(side, y - crank.y, z - crank.z, 0.075);
    return Math.max(1 - hidden, 0.15);
  };
}

type Add = (bone: BikeBone, surface: Surface, ...shapes: Shape[]) => void;
type Both = (shape: Shape) => [Shape, Shape];

function frame(fit: BikeFit, add: Add, both: Both): void {
  const { crank, seatCluster, headTop, headBottom, rearHub, steerAxis, seatAxis, saddle } = fit;
  const headUpper = headTop.clone().addScaledVector(steerAxis, -0.028);
  const headLower = headBottom.clone().addScaledVector(steerAxis, 0.03);
  const seatJoint = seatCluster.clone().addScaledVector(seatAxis, -0.02);

  // Seat tube, top tube, down tube, head tube.
  add('frame', PAINT,
    sweep(line(crank, seatCluster, 6), (t) => [0.018 - 0.002 * t, 0.022 - 0.004 * t], { around: 16 }),
    sweep(line(seatJoint, headUpper, 8), (t) => [0.014 + 0.006 * t, 0.014 + 0.005 * t], { around: 16, square: 2.4 }),
    sweep(line(crank, headLower, 8), (t) => [0.025 - 0.004 * t, 0.027 - 0.003 * t], { around: 18, square: 2.5 }),
    sweep(line(headBottom, headTop, 6), (t) => [0.0245 - 0.005 * Math.sin(Math.PI * t) - 0.003 * t, 0.0255 - 0.004 * Math.sin(Math.PI * t) - 0.003 * t], { around: 20 }),
  );
  // Bottom bracket shell and bearings.
  add('frame', PAINT, at(lathe([[0, -0.036], [0.024, -0.036], [0.026, -0.03], [0.026, 0.03], [0.024, 0.036], [0, 0.036]], 24), 0, crank.y, crank.z));
  add('frame', BLACK, at(lathe([[0.0, -0.043], [0.021, -0.043], [0.021, 0.043], [0, 0.043]], 20), 0, crank.y, crank.z));

  // Chainstays and the dropped seat stays.
  const stay = (from: Vector3, bow: Vector3, r0: [number, number], r1: [number, number]) => {
    const end = v(0.064, rearHub.y, rearHub.z);
    return sweep(curve([from, bow, end], 7), (t) => [r0[0] + (r1[0] - r0[0]) * t, r0[1] + (r1[1] - r0[1]) * t], { around: 12 });
  };
  const chainStart = v(0.024, crank.y + 0.002, crank.z + 0.022);
  add('frame', PAINT, ...both(stay(chainStart, mix(chainStart, v(0.056, rearHub.y, rearHub.z), 0.55).add(v(0.003, -0.003, 0)), [0.009, 0.015], [0.007, 0.009])));
  const stayTop = mix(crank, seatCluster, 0.78).add(v(0.012, 0, 0.012));
  add('frame', PAINT, ...both(stay(stayTop, mix(stayTop, v(0.056, rearHub.y, rearHub.z), 0.3).add(v(0.014, 0, 0)), [0.008, 0.012], [0.006, 0.008])));
  // Dropouts, and the bridge between the seat stays.
  add('frame', DARK_METAL, ...both(at(lathe([[0, -0.003], [0.016, -0.003], [0.016, 0.005], [0, 0.005]], 18), 0.066, rearHub.y, rearHub.z)));

  // Seat clamp and post, with setback at the top.
  add('frame', BLACK, sweep(line(seatCluster.clone().addScaledVector(seatAxis, -0.006), seatCluster.clone().addScaledVector(seatAxis, 0.008), 1), () => [0.0185, 0.021], { around: 16 }));
  const postTop = saddle.clone().addScaledVector(seatAxis, -0.062);
  add('frame', CARBON, sweep(line(mix(crank, seatCluster, 0.9), postTop, 4), () => [0.0136, 0.0165], { around: 16 }));
  add('frame', DARK_METAL, rod(postTop.clone().add(v(-0.021, 0.008, 0)), postTop.clone().add(v(0.021, 0.008, 0)), 0.011));

  // Rear brake caliper on the left chainstay.
  add('frame', BLACK, sweep([v(-0.047, rearHub.y + 0.02, rearHub.z - 0.09), v(-0.05, rearHub.y + 0.034, rearHub.z - 0.045)], () => [0.012, 0.014], { around: 8, square: 5 }));

  // Decals: a band on the down tube and one round the seat tube.
  const band = (a: Vector3, b: Vector3, t0: number, t1: number, rx: number, ry: number) =>
    sweep(line(mix(a, b, t0), mix(a, b, t1), 1), () => [rx, ry], { around: 18, square: 2.5 });
  add('frame', ACCENT, band(crank, headLower, 0.62, 0.86, 0.0231, 0.0256), band(crank, seatCluster, 0.62, 0.7, 0.0173, 0.0201));
}

function cockpit(fit: BikeFit, add: Add, both: Both): void {
  const { headTop, headBottom, steerAxis, frontHub, bar, hood } = fit;
  // Fork: a crown, then two blades that sweep forward to the hub.
  const crown = headBottom.clone().addScaledVector(steerAxis, -0.012);
  add('steerer', PAINT, sweep(line(crown.clone().addScaledVector(steerAxis, 0.014), crown.clone().addScaledVector(steerAxis, -0.016), 2), (t) => [0.024 + 0.012 * t, 0.024 - 0.002 * t], { around: 18, square: 2.4 }));
  const bladeTop = crown.clone().add(v(0.029, -0.002, 0));
  const tip = v(0.054, frontHub.y, frontHub.z);
  const knee = mix(bladeTop, tip, 0.5).add(v(0.006, 0, 0.012));
  add('steerer', PAINT, ...both(sweep(curve([bladeTop, knee, tip], 7), (t) => [0.0085 - 0.003 * t, 0.0195 - 0.0095 * t], { around: 12 })));
  add('steerer', DARK_METAL, ...both(at(lathe([[0, -0.004], [0.012, -0.004], [0.012, 0.005], [0, 0.005]], 16), 0.054, frontHub.y, frontHub.z)));
  add('steerer', BLACK, sweep([v(-0.043, frontHub.y + 0.075, frontHub.z + 0.05), v(-0.046, frontHub.y + 0.125, frontHub.z + 0.05)], () => [0.012, 0.012], { around: 8, square: 5 }));

  // Spacers, top cap, stem.
  const clamp = headTop.clone().addScaledVector(steerAxis, 0.035);
  add('steerer', BLACK,
    rod(headTop.clone().addScaledVector(steerAxis, 0.001), clamp.clone().addScaledVector(steerAxis, 0.021), 0.0175, 0.0175, 18),
    sweep(line(clamp, bar, 3), (t) => [0.0175 - 0.002 * t, 0.017 - 0.001 * t], { around: 14, square: 2.6 }),
    rod(bar.clone().add(v(-0.024, 0, 0)), bar.clone().add(v(0.024, 0, 0)), 0.0195, 0.0195, 18),
  );

  // Handlebar: tops, shoulder, drop, end.
  const w = hood.x;
  const barLine = curve([
    v(0, bar.y, bar.z), v(0.1, bar.y, bar.z), v(w - 0.045, bar.y + 0.001, bar.z - 0.004),
    v(w - 0.008, bar.y, bar.z - 0.03), v(w, bar.y - 0.004, bar.z - 0.066),
    v(w + 0.004, bar.y - 0.04, bar.z - 0.085), v(w + 0.008, bar.y - 0.085, bar.z - 0.066),
    v(w + 0.012, bar.y - 0.118, bar.z - 0.02), v(w + 0.014, bar.y - 0.126, bar.z + 0.04),
  ], 14);
  add('steerer', TAPE, ...both(sweep(barLine, (t) => {
    // Tape wound round it, each turn lapping over the last.
    const r = t < 0.16 ? 0.0125 : 0.0145 + 0.0013 * ((t * 27) % 1);
    return [r, r];
  }, { around: 12, side: v(0, 1, 0) })));
  add('steerer', ACCENT, ...both(rod(v(w + 0.014, bar.y - 0.126, bar.z + 0.04), v(w + 0.0142, bar.y - 0.1265, bar.z + 0.046), 0.0158, 0.012, 12)));

  // Hoods and brake levers.
  const hoodLine = curve([
    v(w, bar.y + 0.004, bar.z - 0.052), v(w - 0.001, bar.y + 0.012, bar.z - 0.085),
    v(w - 0.004, bar.y + 0.02, bar.z - 0.122), v(w - 0.007, bar.y + 0.046, bar.z - 0.146),
    v(w - 0.009, bar.y + 0.064, bar.z - 0.15),
  ], 5);
  add('steerer', RUBBER, ...both(sweep(hoodLine, (t) => {
    const pinch = 1 - 0.18 * Math.sin(Math.PI * Math.min(t * 1.3, 1));
    const end = Math.sqrt(Math.max(1 - Math.max((t - 0.8) / 0.2, 0) ** 2, 0.02));
    return [0.0165 * pinch * end, 0.0205 * pinch * end];
  }, { around: 12, square: 2.5 })));
  const lever = curve([
    v(w - 0.006, bar.y + 0.012, bar.z - 0.15), v(w + 0.002, bar.y - 0.03, bar.z - 0.158),
    v(w + 0.01, bar.y - 0.075, bar.z - 0.142), v(w + 0.015, bar.y - 0.105, bar.z - 0.125),
  ], 5);
  add('steerer', DARK_METAL, ...both(sweep(lever, (t) => [0.0075 - 0.002 * t, 0.0035], { around: 8 })));

  // Bike computer on an out-front mount.
  add('steerer', BLACK,
    rod(bar.clone().add(v(0, 0, -0.012)), bar.clone().add(v(0, 0.018, -0.055)), 0.006, 0.006, 8),
    sweep([v(0, bar.y + 0.026, bar.z - 0.035), v(0, bar.y + 0.031, bar.z - 0.12)], () => [0.026, 0.008], { around: 12, square: 6 }),
  );
  add('steerer', { color: 0x4a6a78, roughness: 0.12 }, sweep([v(0, bar.y + 0.0345, bar.z - 0.042), v(0, bar.y + 0.0382, bar.z - 0.106)], () => [0.021, 0.002], { around: 8, square: 6 }));
}

function saddle(fit: BikeFit, add: Add, both: Both): void {
  const { saddle: s } = fit;
  // From the tail (t = 0) to the nose, 27 cm on; sat on about a third along.
  const stations = Array.from({ length: 19 }, (_, i) => i / 18);
  const width = (t: number) => {
    const wing = 0.071 * (1 - smooth(0.12, 0.62, t)) + 0.019;
    const round = Math.sqrt(1 - Math.max(1 - t / 0.13, 0) ** 2 * 0.9) * Math.sqrt(1 - Math.max((t - 0.93) / 0.07, 0) ** 2 * 0.95);
    return wing * round;
  };
  const shape = sweep(
    stations.map((t) => v(0, s.y - 0.014 + 0.012 * (1 - smooth(0, 0.3, t)) - 0.006 * Math.sin(Math.PI * t), s.z + 0.095 - 0.27 * t)),
    (t) => [width(t), 0.015 * Math.sqrt(1 - Math.max(1 - t / 0.08, 0) ** 2 * 0.8) * Math.sqrt(1 - Math.max((t - 0.95) / 0.05, 0) ** 2 * 0.7)],
    { around: 20, square: 2.7 },
  );
  // The wings slope down to the sides.
  for (let i = 0; i < shape.positions.length; i += 3) {
    shape.positions[i + 1]! -= 5.2 * shape.positions[i]! ** 2;
  }
  add('frame', { color: 0x18181a, roughness: 0.62 }, shape);
  const rail = curve([
    v(0.03, s.y - 0.028, s.z + 0.075), v(0.022, s.y - 0.05, s.z + 0.035),
    v(0.022, s.y - 0.052, s.z - 0.045), v(0.011, s.y - 0.03, s.z - 0.135),
  ], 5);
  add('frame', STEEL, ...both(sweep(rail, () => [0.0035, 0.0035], { around: 6 })));
}

function wheel(hub: Vector3, bone: BikeBone, halfWidth: number, add: Add): void {
  const put = (surface: Surface, shape: Shape) => add(bone, surface, at(shape, 0, hub.y, hub.z));
  // Tyre: 28 mm, round on top and tucked into the rim.
  const tyre = (from: number, to: number, spans: number) =>
    lathe(Array.from({ length: spans + 1 }, (_, i): [number, number] => {
      const a = ((from + ((to - from) * i) / spans) * Math.PI) / 180;
      return [WHEEL_RADIUS - 0.014 + 0.014 * Math.cos(a), 0.014 * Math.sin(a)];
    }), 72);
  put(RUBBER, tyre(-62, 62, 6));
  put(SIDEWALL, tyre(-145, -62, 3));
  put(SIDEWALL, tyre(62, 145, 3));
  // Deep carbon rim.
  put(CARBON, lathe([
    [RIM_OUTER, -0.0125], [RIM_OUTER - 0.004, -0.0132], [RIM_OUTER - 0.022, -0.0135],
    [RIM_INNER + 0.008, -0.0095], [RIM_INNER, -0.003], [RIM_INNER, 0.003],
    [RIM_INNER + 0.008, 0.0095], [RIM_OUTER - 0.022, 0.0135], [RIM_OUTER - 0.004, 0.0132],
    [RIM_OUTER, 0.0125],
  ].reverse() as [number, number][], 72));
  // Decals on the rim's sides show the wheel turning.
  for (const middle of [0, 2.1, 4.2]) {
    for (const side of [1, -1]) {
      const arc = Array.from({ length: 9 }, (_, i) => {
        const a = middle + (i / 8 - 0.5) * 0.62;
        const r = 0.294;
        return v(side * 0.0137, r * Math.cos(a), r * Math.sin(a));
      });
      put({ color: 0xd9dadd, roughness: 0.5 }, sweep(arc, () => [0.0006, 0.006], { around: 6, square: 3 }));
    }
  }
  put(STEEL, rod(v(0, RIM_INNER + 0.002, 0), v(0, RIM_INNER - 0.03, 0), 0.0028, 0.0022, 6));
  // Hub shell with its flanges.
  const f = halfWidth * 0.62;
  put(BLACK, lathe([
    [0, -halfWidth + 0.004], [0.012, -halfWidth + 0.004], [0.013, -f - 0.004], [0.022, -f - 0.002],
    [0.022, -f + 0.002], [0.013, -f + 0.008], [0.012, 0], [0.013, f - 0.008],
    [0.022, f - 0.002], [0.022, f + 0.002], [0.013, f + 0.004], [0.012, halfWidth - 0.004],
    [0, halfWidth - 0.004],
  ], 20));
  // Brake rotor on the left, on a spider.
  const x = -halfWidth + 0.013;
  put(STEEL, lathe([[0.07, x - 0.001], [0.07, x + 0.001], [0.056, x + 0.001], [0.056, x - 0.001]], 40, true));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * 2 * Math.PI;
    put(BLACK, rod(v(x, 0.015 * Math.cos(a), 0.015 * Math.sin(a)), v(x, 0.058 * Math.cos(a + 0.35), 0.058 * Math.sin(a + 0.35)), 0.0032, 0.0028, 6));
  }
}

/** Where the derailleur's wheels hang with the chain on sprocket `cog`. */
export function derailleur(fit: BikeFit, cog: number) {
  const { y, z } = fit.rearHub;
  const x = CHAIN_LINE + (5 - SPROCKETS.findIndex((teeth) => teeth === cog)) * COG_SPACING;
  // It swings down and out of the way of the bigger sprockets.
  const drop = 0.079 + 0.62 * (pitchRadius(cog) - pitchRadius(17));
  return {
    guide: new Vector3(x, y - drop, z - 0.004),
    tension: new Vector3(x, y - drop - 0.061, z - 0.03),
  };
}

/** The sprocket the derailleur is built on; for others it moves. */
export const BUILT_ON = 17;

function drivetrain(fit: BikeFit, add: Add): void {
  const { crank, rearHub, crankLength } = fit;
  const inCrank = (shape: Shape) => at(shape, 0, crank.y, crank.z);

  // Chainrings.
  add('cranks', DARK_METAL,
    inCrank(at(gear(CHAINRINGS[1], pitchRadius(CHAINRINGS[1]), 0.082, 0.0035), CHAIN_LINE, 0, 0)),
    inCrank(at(gear(CHAINRINGS[0], pitchRadius(CHAINRINGS[0]), 0.052, 0.003), CHAIN_LINE - 0.008, 0, 0)));
  // Spider: four arms, uneven like the real ones.
  for (const degrees of [35, 145, 215, 325]) {
    const a = (degrees * Math.PI) / 180;
    add('cranks', BLACK, inCrank(sweep([v(CHAIN_LINE + 0.013, 0, 0), v(CHAIN_LINE + 0.004, 0.086 * Math.cos(a), 0.086 * Math.sin(a))], (t) => [0.0075 - 0.003 * t, 0.014 - 0.005 * t], { around: 10, square: 3 })));
  }
  add('cranks', DARK_METAL, inCrank(rod(v(-0.074, 0, 0), v(0.074, 0, 0), 0.012, 0.012, 16)));
  // Crank arms: right one up, left one down, at rest.
  for (const side of [1, -1]) {
    const from = v(side * 0.066, 0, 0);
    const to = v(side * 0.078, side * crankLength, 0);
    const past = to.clone().add(v(0, side * 0.012, 0));
    const before = from.clone().add(v(0, -side * 0.016, 0));
    add('cranks', BLACK, inCrank(sweep([before, ...line(from, to, 6), past], (t) => [0.0085 - 0.002 * t, 0.017 - 0.004 * t], { around: 12, square: 3 })));
    // Pedal: an axle, and a body the shoe clips on to.
    const axle = at(rod(v(side * 0.08, 0, 0), v(side * (PEDAL_OUT + 0.028), 0, 0), 0.0065, 0.0055, 10), 0, side * crankLength, 0);
    add('cranks', STEEL, inCrank(axle));
    const platform = sweep(
      [-0.036, -0.026, 0, 0.02, 0.034, 0.044].map((z) => v(side * PEDAL_OUT, side * crankLength + (z > 0.03 ? 0.004 : 0), z)),
      (t) => [0.031 - 0.012 * Math.abs(t - 0.45) ** 2 * 4, 0.0075 - 0.004 * Math.abs(t - 0.4) * 2],
      { around: 12, square: 4 },
    );
    add(side > 0 ? 'pedalR' : 'pedalL', BLACK, inCrank(platform));
  }

  SPROCKETS.forEach((teeth, i) => {
    const x = CHAIN_LINE + (5 - i) * COG_SPACING;
    add('cassette', { ...STEEL, color: i % 2 ? 0x9da1a8 : 0xc6cad0, roughness: 0.3 }, at(gear(teeth, pitchRadius(teeth), 0.014, 0.0018), x, rearHub.y, rearHub.z));
  });
  add('cassette', DARK_METAL, at(rod(v(CHAIN_LINE - 0.021, 0, 0), v(CHAIN_LINE + 0.022, 0, 0), 0.0165, 0.0165, 16), 0, rearHub.y, rearHub.z));

  // Rear derailleur: hanger, body, cage with two jockey wheels.
  const { guide, tension } = derailleur(fit, BUILT_ON);
  const jockey = pitchRadius(JOCKEY_TEETH) - 0.001;
  add('guide', BLACK, at(gear(JOCKEY_TEETH, jockey, 0.005, 0.003), guide.x, guide.y, guide.z));
  add('tension', BLACK, at(gear(JOCKEY_TEETH, jockey, 0.005, 0.003), tension.x, tension.y, tension.z));
  for (const x of [CHAIN_LINE - 0.006, CHAIN_LINE + 0.006]) {
    add('cage', DARK_METAL, sweep([v(x, guide.y + 0.008, guide.z + 0.003), v(x, tension.y - 0.008, tension.z - 0.004)], () => [0.0012, 0.011], { around: 8, square: 3 }));
  }
  add('mech', BLACK,
    sweep(curve([v(0.068, rearHub.y - 0.006, rearHub.z + 0.004), v(0.074, rearHub.y - 0.04, rearHub.z + 0.014), v(CHAIN_LINE + 0.012, guide.y + 0.004, guide.z + 0.002)], 4), () => [0.009, 0.013], { around: 10, square: 3 }));
}

function chainLine(fit: BikeFit, { ring, cog }: Gear): BikeModel['chains'][number] {
  const { crank, rearHub } = fit;
  const { guide, tension } = derailleur(fit, cog);
  const jockey = pitchRadius(JOCKEY_TEETH);
  const points = beltPath([
    { y: crank.y, z: crank.z, radius: pitchRadius(ring), turns: 1 },
    { y: tension.y, z: tension.z, radius: jockey, turns: 1 },
    { y: guide.y, z: guide.z, radius: jockey, turns: -1 },
    { y: rearHub.y, z: rearHub.z, radius: pitchRadius(cog), turns: 1 },
  ], 0);
  // The chain runs at a slant between a ring and a sprocket that aren't in line.
  const ringX = CHAIN_LINE - (ring === CHAINRINGS[0] ? 0.008 : 0);
  const middle = (crank.z + rearHub.z) / 2;
  for (const p of points) p.x = p.z < middle ? ringX : guide.x;
  let length = 0;
  points.forEach((p, i) => (length += p.distanceTo(points[(i + 1) % points.length]!)));
  // Whole pairs of links, so that the pattern closes on itself.
  return { points, links: Math.round(length / 0.0254) * 2 };
}

function bottle(fit: BikeFit, add: Add): void {
  const { crank, headBottom } = fit;
  const direction = headBottom.clone().sub(crank).normalize();
  const out = v(0, direction.z, -direction.y).multiplyScalar(-1);
  const place = new Matrix4().makeBasis(direction, out, v(0, 0, 0).crossVectors(direction, out));
  const foot = crank.clone().addScaledVector(direction, 0.13).addScaledVector(out, 0.066);
  place.setPosition(foot);
  const turned = (profile: [number, number][]) => transform(lathe(profile, 22), place);
  add('frame', ACCENT, turned([[0, 0], [0.034, 0], [0.0365, 0.005], [0.0365, 0.07], [0.033, 0.078], [0.033, 0.09], [0.0365, 0.098], [0.0365, 0.14], [0.03, 0.156]]));
  add('frame', BLACK, turned([[0.0315, 0.153], [0.0315, 0.168], [0.012, 0.176], [0.01, 0.192], [0, 0.192]]));
  add('frame', PAINT, turned([[0.0367, 0.024], [0.0367, 0.062]]));
  // Cage.
  const cage = [0.012, 0.078].map((x) => turned([[0.0372, x], [0.0392, x], [0.0392, x + 0.008], [0.0372, x + 0.008]]));
  add('frame', DARK_METAL, ...cage);
  add('frame', CARBON, sweep([foot.clone().addScaledVector(out, -0.041), foot.clone().addScaledVector(out, -0.041).addScaledVector(direction, 0.13)], () => [0.012, 0.004], { around: 8 }));
}

/** One wheel's spokes about the hub at the origin, as thin blades. */
export function buildSpokes(wheelName: 'front' | 'rear'): BufferGeometry {
  const parts = new PartBuilder();
  const count = SPOKES[wheelName];
  const halfWidth = wheelName === 'front' ? 0.05 : 0.066;
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const a = (i / count) * 2 * Math.PI;
    // Laced: each leaves its flange pointing forward or back in turn.
    const b = a + (i % 4 < 2 ? 1 : -1) * 1.05;
    const flange = v(side * halfWidth * 0.62, 0.021 * Math.cos(b), 0.021 * Math.sin(b));
    const rim = v(side * 0.002, (RIM_INNER + 0.002) * Math.cos(a), (RIM_INNER + 0.002) * Math.sin(a));
    parts.add(sweep([flange, rim], () => [0.0009, 0.0014], { around: 4 }), 0, { color: 0x9a9da3, roughness: 0.35, metalness: 0.9 });
  }
  return parts.build();
}

/** What turning spokes blur into: a disc across the hub and rim. */
export function buildSpokeBlur(): BufferGeometry {
  const parts = new PartBuilder();
  const surface: Surface = { color: 0x9a9da3, roughness: 0.6 };
  parts.add(lathe([[RIM_INNER, 0.003], [0.022, 0.03]], 48), 0, surface);
  parts.add(lathe([[0.022, -0.03], [RIM_INNER, -0.003]], 48), 0, surface);
  return parts.build();
}

function smooth(lo: number, hi: number, x: number): number {
  const t = Math.min(Math.max((x - lo) / (hi - lo), 0), 1);
  return t * t * (3 - 2 * t);
}
