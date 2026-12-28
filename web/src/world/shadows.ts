import {
  DirectionalLight,
  Matrix4,
  Object3D,
  ShadowBaseNode,
  Vector3,
  type LightShadow,
  type Node,
  type NodeBuilder,
  type TextureNode,
} from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  dot,
  float,
  length,
  max,
  mix,
  reference,
  renderGroup,
  shadow,
  shadowPositionWorld,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import type { Atmosphere } from './biomes/biome';

/**
 * Which shadow maps a caster is drawn into. Layer 0 is everything the player
 * sees; its shadow casters (the rider, posts, buildings) go into the near map.
 * Objects on the other layers only cast shadows and are never seen themselves,
 * so trees can cast from cheaper shapes than the ones on screen.
 */
export const SHADOW_LAYERS = { near: 1, middle: 2, far: 3, hills: 4 } as const;

interface Level {
  /** Half the width of the map, metres. */
  radius: number;
  /** Used for things at most this far from its centre, measured on level ground. */
  ground: number;
  /** How far its centre sits ahead of the rider, along the view. */
  ahead: number;
  /** Redrawn after moving this far; 0 redraws every frame. */
  step: number;
  mapSize: number;
  /** Extent along the sun's rays. */
  depth: number;
  layers: readonly number[];
  normalBias: number;
  /** Metres a surface must be behind a caster to be in its shadow. */
  bias: number;
}

/**
 * Three nested maps. The near one is sharp and redrawn every frame. The others
 * hold only things that stand still, so they are redrawn just once in a while
 * and cost nothing in between.
 */
const LEVELS: readonly Level[] = [
  { radius: 26, ground: 44, ahead: 15, step: 0, mapSize: 2048, depth: 1000, layers: [0, SHADOW_LAYERS.near], normalBias: 0.03, bias: 0.012 },
  { radius: 115, ground: 190, ahead: 66, step: 8, mapSize: 2048, depth: 1600, layers: [SHADOW_LAYERS.middle], normalBias: 0.12, bias: 0.06 },
  { radius: 900, ground: 1450, ahead: 380, step: 110, mapSize: 2048, depth: 4400, layers: [SHADOW_LAYERS.far], normalBias: 1.2, bias: 1 },
];
/**
 * With a low sun, hills throw shadows over kilometres. They get a map of their
 * own that applies at every distance: the finer maps leave them out, and a
 * hillside must not light up as the rider gets close.
 */
const hillsLevel = (radius: number): Level => {
  const wider = radius / LEVELS[2]!.radius;
  return {
    radius,
    ground: LEVELS[2]!.ground * wider,
    ahead: LEVELS[2]!.ahead * wider,
    step: LEVELS[2]!.step * wider,
    mapSize: wider > 1.5 ? 2048 : 1024,
    // Mountains high above the map's plane have to fit in as well.
    depth: Math.max(LEVELS[2]!.depth, radius * 3.6),
    layers: [SHADOW_LAYERS.hills],
    normalBias: 3 * Math.max(wider / 2, 1),
    bias: 2.5 * Math.max(wider / 2, 1),
  };
};
/** In the `userData` of a material: only hills and clouds shade it, not what stands beside it. */
export const ONLY_HILLS = 'onlyHillsShade';
/** Sine of the sun's elevation below which hills matter: about 27 degrees. */
const LOW_SUN = 0.45;
/** From this fraction of a map's radius outwards it fades into the next one. */
const FADE_FROM = 0.82;

/** The part of the world whose shadows land in a map. */
export interface Footprint {
  /** Whether anything of an upright thing's shadow may fall into the map. */
  touches(x: number, y: number, z: number, height: number, radius: number): boolean;
  /** Centre on the ground, and the distance from it beyond which nothing touches. */
  readonly centre: Vector3;
  readonly reach: number;
}

type ShadowLight = Object3D & { target: Object3D; shadow: LightShadow; castShadow: boolean };

/**
 * The sun's shadows. A single map is either blurry or short; this picks the
 * sharpest one covering each point. Maps have a fixed size and move in whole
 * texels, so shadow edges stay put while the rider moves and the camera turns.
 */
export class SunShadows extends ShadowBaseNode {
  private readonly lights: ShadowLight[] = [];
  private readonly nodes: Node<'float'>[] = [];
  private readonly levels: readonly Level[];
  private readonly centres;
  private readonly right = uniform(new Vector3()).setGroup(renderGroup);
  private readonly up = uniform(new Vector3()).setGroup(renderGroup);
  private readonly toSun: Vector3;
  private readonly drawnVersion: number[];
  private readonly placed: boolean[];
  private readonly wanted = new Vector3();

  constructor(
    sun: DirectionalLight,
    toSun: Vector3,
    /** Light let through by clouds at a world position, 0 to 1. */
    private readonly clouds: (position: Node<'vec3'>) => Node<'float'>,
    /** How far around hills throw shadows, and whether they do with a high sun: cliffs do. */
    { radius, always }: Atmosphere['hills'],
  ) {
    super(sun);
    this.toSun = toSun.clone().normalize();
    const hills = always || this.toSun.y < LOW_SUN;
    this.levels = hills ? [...LEVELS, hillsLevel(radius)] : LEVELS;
    this.centres = this.levels.map(() => uniform(new Vector3(Infinity, 0, 0)).setGroup(renderGroup));
    this.drawnVersion = this.levels.map(() => -1);
    this.placed = this.levels.map(() => false);
    // The same axes that shadow cameras get from `lookAt`.
    const view = new Matrix4().lookAt(this.toSun, new Vector3(), new Vector3(0, 1, 0));
    view.extractBasis(this.right.value, this.up.value, new Vector3());

    for (const level of this.levels) {
      const light = new Object3D() as ShadowLight;
      light.target = new Object3D();
      light.castShadow = true;
      light.shadow = sun.shadow.clone();
      light.shadow.mapSize.set(level.mapSize, level.mapSize);
      light.shadow.autoUpdate = level.step === 0;
      light.shadow.normalBias = level.normalBias;
      light.shadow.bias = -level.bias / level.depth;
      // Shadows of hills are blurry anyway, and looked up everywhere.
      light.shadow.filterNode = (level.layers[0] === SHADOW_LAYERS.hills ? quickFilter : softFilter) as never;
      const { camera } = light.shadow as unknown as DirectionalLight['shadow'];
      camera.left = camera.bottom = -level.radius;
      camera.right = camera.top = level.radius;
      camera.near = 1;
      camera.far = level.depth;
      // Without a map of their own, hills go with the other distant things.
      const layers = level === LEVELS[2] && !hills ? [...level.layers, SHADOW_LAYERS.hills] : level.layers;
      camera.layers.mask = layers.reduce((mask, layer) => mask | (1 << layer), 0);
      camera.updateProjectionMatrix();
      this.lights.push(light);
      this.nodes.push(shadow(light as never, light.shadow) as unknown as Node<'float'>);
    }
  }

  override setup(builder: NodeBuilder): Node {
    return Fn(() => {
      this.setupShadowPosition(builder);
      const position = shadowPositionWorld as unknown as Node<'vec3'>;
      if (builder.material?.userData[ONLY_HILLS]) {
        const open = this.clouds(position);
        return this.nodes[3] ? open.mul(mix(this.nodes[3], 1, smoothstep(FADE_FROM, 0.98, this.reachOf(3, position)))) : open;
      }
      /** 0 at a map's centre, 1 at its border. */
      const reach = this.levels.map((_, i) => this.reachOf(i, position).toVar());
      const [near, middle, far] = this.nodes.slice(0, 3).map((node, i) => {
        const lit = float(1).toVar();
        const covered = reach[i]!.lessThan(0.995);
        const needed = i === 0 ? covered : covered.and(reach[i - 1]!.greaterThan(FADE_FROM));
        If(needed, () => {
          lit.assign(node);
        });
        return lit;
      }) as unknown as [Node<'float'>, Node<'float'>, Node<'float'>];
      const fade = (i: number) => smoothstep(FADE_FROM, 0.98, reach[i]!);
      const beyond = mix(far, 1, fade(2));
      const lit = mix(near, mix(middle, beyond, fade(1)), fade(0)).mul(this.clouds(position));
      return this.nodes[3] ? lit.mul(mix(this.nodes[3], 1, fade(3))) : lit;
    })() as unknown as Node;
  }

  /** How far out in a map a point is: 0 at its centre, 1 at its border. */
  private reachOf(i: number, position: Node<'vec3'>): Node<'float'> {
    const { radius, ground } = this.levels[i]!;
    const offset = position.sub(this.centres[i]!).toVar();
    return max(
      max(abs(dot(offset, this.right)), abs(dot(offset, this.up))).div(radius),
      length(offset.xz).div(ground),
    ) as unknown as Node<'float'>;
  }

  /** Whether the maps that `reaching` reads exist: from the second frame on. */
  ready(): boolean {
    return this.lights.slice(1).every((light) => light.shadow.map?.depthTexture);
  }

  /**
   * Share of sunlight at a point in the air: a single sample per map, for
   * effects that average many of them. Leaves out the finest map.
   */
  reaching(position: Node<'vec3'>): Node<'float'> {
    const lit = float(1).toVar();
    const sample = (i: number, apply: (seen: Node<'float'>, share: Node<'float'>) => void) => {
      const reach = this.reachOf(i, position).toVar();
      If(reach.lessThan(0.98), () => {
        const { shadow: map } = this.lights[i]!;
        const at = uniform(map.matrix).mul(vec4(position, 1)).xyz.toVar();
        const where = vec2(at.x, at.y.oneMinus());
        const seen = (texture(map.map!.depthTexture!, where) as TextureNode).compare(at.z);
        apply(
          seen as unknown as Node<'float'>,
          smoothstep(FADE_FROM, 0.98, reach).oneMinus() as unknown as Node<'float'>,
        );
      });
    };
    // From the wide map to the finer one inside it.
    for (const i of [2, 1]) sample(i, (seen, share) => lit.assign(mix(lit, seen, share)));
    if (this.nodes[3]) sample(3, (seen, share) => lit.mulAssign(mix(float(1), seen, share)));
    return lit.mul(this.clouds(position)) as unknown as Node<'float'>;
  }

  /**
   * Moves the maps along. Call first in a frame; then list what casts shadows
   * by the footprints of the maps that moved, and call `draw`.
   */
  aim(rider: Vector3, forward: Vector3): void {
    const right = this.right.value;
    const up = this.up.value;
    this.levels.forEach((level, i) => {
      const wanted = this.wanted.copy(rider).addScaledVector(forward, level.ahead);
      const centre = this.centres[i]!.value;
      this.placed[i] = level.step === 0 || !(wanted.distanceTo(centre) < level.step);
      if (!this.placed[i]) return;

      const texel = (2 * level.radius) / level.mapSize;
      const u = wanted.dot(right);
      const v = wanted.dot(up);
      centre
        .copy(wanted)
        .addScaledVector(right, Math.round(u / texel) * texel - u)
        .addScaledVector(up, Math.round(v / texel) * texel - v);
      const light = this.lights[i]!;
      light.target.position.copy(centre);
      light.position.copy(centre).addScaledVector(this.toSun, level.depth / 2);
      light.updateMatrixWorld();
      light.target.updateMatrixWorld();
    });
  }

  /** Whether a map moved in this frame. */
  moved(name: 'middle' | 'far'): boolean {
    return this.placed[name === 'middle' ? 1 : 2]!;
  }

  /** `slack` widens it by the distance the map may move before asking again. */
  footprint(name: 'near' | 'middle' | 'far', slack = 0): Footprint {
    const i = name === 'near' ? 0 : name === 'middle' ? 1 : 2;
    const level = this.levels[i]!;
    const { toSun } = this;
    const [right, up] = [this.right.value, this.up.value];
    const centre = this.centres[i]!.value.clone();
    const flat = Math.hypot(toSun.x, toSun.z);
    const half = level.radius + slack;
    return {
      centre,
      reach: level.ground + slack + (30 * flat) / toSun.y,
      touches(x, y, z, height, radius) {
        const dx = x - centre.x;
        const dy = y - centre.y;
        const dz = z - centre.z;
        if (Math.abs(dx * right.x + dz * right.z) > half + radius) return false;
        const v = dx * up.x + dy * up.y + dz * up.z;
        if (v - radius > half || v + height * up.y + radius < -half) return false;
        // From the foot, the shadow runs away from the sun: is any of it close enough?
        const length = (height * flat) / toSun.y;
        const along = Math.min(Math.max((dx * toSun.x + dz * toSun.z) / Math.max(flat, 1e-6), 0), length);
        const nearestX = dx - (toSun.x / Math.max(flat, 1e-6)) * along;
        const nearestZ = dz - (toSun.z / Math.max(flat, 1e-6)) * along;
        return Math.hypot(nearestX, nearestZ) < level.ground + slack + radius;
      },
    };
  }

  /**
   * Has the maps redrawn that moved, or whose casters changed: the versions
   * change when standing things were added or removed.
   */
  draw(versions: { middle: number; far: number }): void {
    this.lights.forEach((light, i) => {
      const version = i === 0 ? 0 : i === 1 ? versions.middle : versions.far;
      if (!this.placed[i] && version === this.drawnVersion[i]) return;
      this.drawnVersion[i] = version;
      light.shadow.needsUpdate = true;
    });
  }

  override dispose(): void {
    for (const node of this.nodes) node.dispose();
    for (const light of this.lights) light.shadow.dispose();
    super.dispose();
  }
}

/** Three texels wide, from four bilinear comparisons. */
const quickFilter = Fn(
  ({ depthTexture, shadowCoord, shadow: lightShadow }: FilterInput) => {
    const size = reference('mapSize', 'vec2', lightShadow).setGroup(renderGroup) as unknown as Node<'vec2'>;
    const at = (x: number, y: number) =>
      (texture(depthTexture, shadowCoord.xy.add(vec2(x, y).div(size))) as TextureNode).compare(
        shadowCoord.z,
      ) as unknown as Node<'float'>;
    return at(-0.4, -1).add(at(1, -0.4)).add(at(0.4, 1)).add(at(-1, 0.4)).div(4);
  },
);

type FilterInput = {
  depthTexture: Parameters<typeof texture>[0];
  shadowCoord: Node<'vec3'>;
  shadow: LightShadow;
};

/**
 * A 5-texel-wide smooth kernel from nine bilinear comparisons. Unlike the
 * renderer's default it has no per-pixel noise, which would shimmer without
 * temporal antialiasing.
 */
const softFilter = Fn(
  ({
    depthTexture,
    shadowCoord,
    shadow: lightShadow,
  }: FilterInput) => {
    const size = reference('mapSize', 'vec2', lightShadow).setGroup(renderGroup) as unknown as Node<'vec2'>;
    const position = shadowCoord.xy.mul(size).add(0.5);
    const base = position.floor();
    const f = position.sub(base).toVar();
    const corner = base.sub(0.5).toVar();
    // Weights and offsets of a 3-tap split of the kernel [1 3 4 3 1] per axis.
    const w0 = float(4).sub(f.mul(3));
    const w1 = vec2(7);
    const w2 = float(1).add(f.mul(3));
    const o0 = float(3).sub(f.mul(2)).div(w0).sub(2);
    const o1 = float(3).add(f).div(w1);
    const o2 = f.div(w2).add(2);
    const at = (ox: Node<'float'>, oy: Node<'float'>) =>
      (texture(depthTexture, corner.add(vec2(ox, oy)).div(size)) as TextureNode).compare(
        shadowCoord.z,
      ) as unknown as Node<'float'>;
    const row = (oy: Node<'float'>, wy: Node<'float'>) =>
      at(o0.x, oy)
        .mul(w0.x)
        .add(at(o1.x, oy).mul(w1.x))
        .add(at(o2.x, oy).mul(w2.x))
        .mul(wy);
    return row(o0.y, w0.y).add(row(o1.y, w1.y)).add(row(o2.y, w2.y)).div(144);
  },
);
