import { MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, If, attribute, cameraPosition, color, float, length, max, mix, normalWorldGeometry, normalize, positionWorld, smoothstep, texture, time, vec2, vec3,
} from 'three/tsl';
import { earthColor, meadowColor, shade, slope, toView } from '../../materials';
import type { WorldTextures } from '../../textures';
import type { Biome } from '../biome';
import { CANOPY_METRES, createCanopy } from './canopy';
import { graniteColor } from './granite';
import { SAND, seaFloor, throughWater } from './water';

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

/** White sand, heath and granite, down into the sea. */
export function createCoastGroundMaterial(textures: WorldTextures, { meadow, road }: Biome, level: number): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ metalness: 0 });
  const at = positionWorld.xz as unknown as Vec2;
  /** Heath, sand, near the road, granite. */
  const cover = attribute<'vec4'>('cover', 'vec4');
  const distance = length(positionWorld.sub(cameraPosition)).toVar();
  const depth = float(level).sub(positionWorld.y).toVar() as unknown as Float;
  const turf = texture(textures.turf, at.div(3.3));
  const grit = texture(textures.gravel, at.div(1.4));
  const mottle = texture(textures.noise, at.div(17));
  const middle = texture(textures.noise, at.div(83).add(0.3));
  const crowns = createCanopy();
  material.addEventListener('dispose', () => crowns.dispose());
  const canopy = texture(crowns, at.div(CANOPY_METRES));

  material.colorNode = Fn(() => {
    const near = smoothstep(18, 110, distance).oneMinus().toVar();
    const result = vec3(0).toVar();
    If(depth.lessThan(1), () => {
      const heath = meadowColor(textures, meadow, Infinity, positionWorld as unknown as Vec3).mul(shade(turf.b, 0.7)).toVar();
      // Low growth, closed from bush to bush: one kind here and another there, no two crowns alike.
      const kinds = texture(textures.noise, at.div(150).add(0.1));
      const tone = canopy.a.mul(0.5).add(middle.g.mul(0.3)).add(kinds.b.sub(0.5).mul(0.9)).add(0.1).clamp(0, 1).toVar();
      const thicket = mix(color(0x343f22), color(0x5f6639), smoothstep(0.05, 0.85, tone)).toVar();
      thicket.assign(mix(thicket, color(0x6b7256), smoothstep(0.55, 0.8, canopy.a).mul(smoothstep(0.5, 0.62, kinds.g)).mul(0.8)));
      thicket.assign(mix(thicket, color(0x84762f), smoothstep(0.82, 0.92, canopy.a).mul(smoothstep(0.46, 0.6, kinds.r)).mul(0.75)));
      // Dark where one looks in between the crowns, and full of twigs and leaves close by.
      thicket.mulAssign(mix(float(0.4), 1.2, smoothstep(0.1, 0.8, canopy.b)).mul(shade(middle.r, 0.25)));
      thicket.mulAssign(shade(turf.b, near.mul(0.9)).mul(shade(grit.g, near.mul(0.5))));
      // It creeps out of the thicket onto the verge, in mats between the grass.
      const mats = smoothstep(0.42, 0.56, mottle.b.mul(0.55).add(canopy.b.mul(0.2)).add(turf.g.mul(0.25))).mul(0.85);
      const closed = smoothstep(0.02, 0.4, cover.x.add(mottle.r.sub(0.5).mul(0.3))).mul(smoothstep(0, 0.08, cover.x));
      heath.assign(mix(heath, thicket.mul(mix(float(0.72), 1, closed)), max(closed, mats)));
      // Dry stalks and bare soil between the tufts.
      heath.assign(mix(heath, color(0x8a7650).mul(shade(grit.b, 0.4)), smoothstep(0.5, 0.68, turf.g.mul(0.5).add(mottle.r.mul(0.5))).mul(0.6).mul(cover.x.oneMinus())));
      result.assign(heath);
      // Pale sand shows wherever nothing grows.
      const sandy = color(SAND).mul(shade(mottle.g, 0.1)).mul(shade(grit.b, near.mul(0.12))).toVar();
      const bare = smoothstep(0.35, 0.62, cover.y.add(mottle.g.sub(0.5).mul(0.6)).add(middle.g.sub(0.5).mul(0.45)).add(turf.b.sub(0.5).mul(0.3)));
      const gaps = smoothstep(0.64, 0.74, middle.b.mul(0.6).add(mottle.b.mul(0.4))).mul(0.55);
      const dirty = mix(sandy.mul(vec3(0.86, 0.8, 0.7)), sandy, cover.y);
      result.assign(mix(result, dirty, max(bare, gaps.mul(cover.w.oneMinus()))));
      const rock = smoothstep(0.38, 0.55, cover.w.add(mottle.g.sub(0.5).mul(0.5))).toVar();
      If(rock.greaterThan(0), () => {
        result.assign(mix(result, graniteColor(textures, positionWorld as unknown as Vec3, normalWorldGeometry as unknown as Vec3), rock));
      });
      // Beside the road the ground was scraped off, down to the orange below.
      If(cover.z.greaterThan(0.6), () => {
        const verge = earthColor(textures, road.earth!.verge, at);
        result.assign(mix(result, verge, smoothstep(0.87, 0.97, cover.z.add(mottle.b.sub(0.5).mul(0.2)).add(turf.b.sub(0.5).mul(0.14)))));
      });
      // Where the last wave has been, sand is darker.
      const wet = smoothstep(-0.42, -0.12, depth.add(mottle.g.sub(0.5).mul(0.25)));
      result.mulAssign(mix(vec3(1), vec3(0.74, 0.73, 0.7), wet));
    });
    If(depth.greaterThan(0), () => {
      const floor = seaFloor(textures, at, depth, cover.w as unknown as Float).toVar();
      // Waves gather the sun into a net of bright lines on the bottom.
      If(distance.lessThan(160).and(depth.lessThan(7)), () => {
        const net = (scale: number, drift: Vec2) => texture(textures.swell, at.div(scale).add(drift.mul(time))).b;
        const lines = net(5.1, vec2(0.021, 0.013) as unknown as Vec2).sub(net(4.3, vec2(-0.017, 0.02) as unknown as Vec2)).abs();
        const gathered = smoothstep(0.0, 0.16, lines).oneMinus().pow(2).sub(0.3);
        floor.mulAssign(gathered.mul(0.5).mul(smoothstep(60, 160, distance).oneMinus()).mul(smoothstep(0.1, 0.9, depth)).mul(smoothstep(3, 7, depth).oneMinus()).add(1));
      });
      result.assign(mix(result, throughWater(floor as unknown as Vec3, depth), smoothstep(0, 0.1, depth)));
    });
    return result;
  })();
  const dry = smoothstep(-0.2, 0.3, depth).oneMinus();
  // The wind draws ripples on open sand.
  const bump = slope(turf).mul(cover.y.oneMinus().mul(0.4).add(0.08)).add(slope(grit).mul(smoothstep(12, 70, distance).oneMinus().mul(0.18)))
    .add(slope(canopy).mul(smoothstep(0.1, 0.5, cover.x)).mul(0.6)).mul(dry);
  // Under water the light comes from the surface, however the bottom lies.
  const lie = mix(vec3(0, 1, 0), normalWorldGeometry, dry.mul(0.75).add(0.25));
  material.normalNode = toView(normalize(lie.add(vec3(bump.x, 0, bump.y))) as unknown as Vec3);
  material.roughnessNode = mix(float(1), 0.55, smoothstep(-0.3, -0.05, depth).mul(smoothstep(0, 0.1, depth).oneMinus()));
  return material;
}
