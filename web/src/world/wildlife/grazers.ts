import { DynamicDrawUsage, Group, InstancedBufferAttribute, Mesh, type InstancedBufferGeometry, type Material, type Vector3 } from 'three/webgpu';
import type { Coat } from '../biomes/biome';
import type { Ground } from '../ground';
import type { TierName } from '../look/quality';
import { clamp, hash2, mix, smoothstep } from '../noise';
import { shareGeometry } from '../plants/portraits';
import type { SurfacePoint, Terrain } from '../terrain';
import type { WorldTextures } from '../textures';
import { BEASTS, bodyOf, writeHold, type Beast, type BeastName, type Hold } from './beasts';
import { createCoatMaterial, createShadowMaterial, Herd, type Sunshine } from './coatMaterial';
import type { Animal, GrazingHerd } from './herds';

/** Up to where they are drawn, metres, and from where on they shrink. */
const SHOWN = 520;
const SHRINKS_FROM = 440;
/** Of one kind at a time. */
const MOST = 44;
const FINE: Record<TierName, number> = { high: 45, medium: 32, low: 16 };
const SHADOWS: Record<TierName, number> = { high: 160, medium: 130, low: 80 };
/** Seconds after which it is asked again how high the ground is: from afar it was drawn coarser. */
const REGROUND = 1.5;
/** Pictures of a new world for which all of them are drawn, so that their shaders are made. */
const REHEARSAL = 8;
/** How far a head turns, radians. */
const NECK = 1.1;

const KEYS = ['trunk', 'neck', 'throat', 'head', 'down'] as const;

/** One animal: it feeds, chews, lies about, and some look up at who comes along. It never leaves its place. */
export class Grazer {
  y = 0;
  private slope = 0;
  private across = 0;
  private look = 0;
  private clock: number;
  private wait = 0;
  private turns = 0;
  private grounded = false;
  private target: Hold;
  private readonly resting: boolean;
  private readonly hold: Hold;
  private readonly stance: readonly number[];
  watching = false;

  constructor(readonly home: Animal, readonly beast: Beast, private readonly seed: number) {
    this.clock = this.own(1) * 60;
    this.resting = beast.lies !== undefined && this.own(2) < 0.24;
    this.stance = [3, 4, 5, 6].map((salt) => (this.own(salt) - 0.5) * 0.24);
    this.target = this.next();
    this.hold = { ...this.target };
  }

  private own = (salt: number): number => hash2(this.seed, salt, 740);

  /** What it does next while nobody comes by. */
  private next(): Hold {
    const { feeding, up } = this.beast.holds;
    const dice = this.own(100 + (this.turns = (this.turns + 1) % 4096));
    this.wait = mix(6, 20, this.own(5000 + this.turns));
    if (this.resting) return { ...up, neck: up.neck * 0.5, throat: up.throat * 0.7, down: 1 };
    return dice < 0.72 ? feeding : up;
  }

  regrounded(): void {
    this.grounded = false;
  }

  update(dt: number, visitor: { x: number; z: number }, heightAt: (x: number, z: number) => number): void {
    this.clock += dt;
    const { x, z, heading } = this.home;
    if (!this.grounded) {
      const [dx, dz] = [Math.sin(heading) * 0.6, -Math.cos(heading) * 0.6];
      this.y = heightAt(x, z);
      this.slope = clamp(Math.atan((heightAt(x + dx, z + dz) - heightAt(x - dx, z - dz)) / 1.2), -0.4, 0.4);
      this.across = clamp((heightAt(x + dz, z - dx) - heightAt(x - dz, z + dx)) / 1.2, -0.4, 0.4);
      this.grounded = true;
    }
    const distance = Math.hypot(visitor.x - x, visitor.z - z);
    // Not all of them care.
    const notices = this.own(7) < 0.65 ? mix(26, 55, this.own(8)) : 0;
    if (!this.watching && distance < notices) {
      this.watching = true;
      if (!this.resting) this.target = this.beast.holds.up;
    } else if (this.watching && distance > notices + 12) {
      this.watching = false;
      this.wait = 2 * this.own(9);
    }
    if (!this.watching && (this.wait -= dt) < 0) this.target = this.next();
    const soft = 1 - Math.exp(-dt / 0.45);
    for (const key of KEYS) this.hold[key] += (this.target[key] - this.hold[key]) * soft;
    const wanted = this.watching
      ? -clamp(turnBetween(heading, Math.atan2(visitor.x - x, -(visitor.z - z))), -NECK, NECK)
      : this.target === this.beast.holds.feeding ? 0.22 * Math.sin(this.clock * 0.31 + this.seed) : 0.5 * Math.sin(this.clock * 0.17 + this.seed);
    this.look += (wanted - this.look) * (1 - Math.exp(-dt / 0.5));
  }

  /** Puts it into the shader's numbers; places are relative to an origin. */
  write(herd: Herd, slot: number, originX: number, originZ: number): void {
    const t = this.clock;
    Object.assign(shown, this.hold);
    if (this.target === this.beast.holds.feeding) {
      // Tears off a tuft, moves on to the next.
      shown.head += 0.09 * Math.sin(t * 3.7) * smoothstep(-0.3, 0.4, Math.sin(t * 0.8 + this.seed));
      shown.neck += 0.05 * Math.sin(t * 0.6 + this.seed * 2);
    } else shown.head += 0.022 * Math.sin(t * 6.5) + 0.03 * Math.sin(t * 0.9 + this.seed);
    const swish = 0.28 * Math.sin(t * 3.1) * smoothstep(0.55, 0.95, Math.sin(t * 0.37 + this.seed));
    const { size, tone, x, z, heading } = this.home;
    herd.place(slot, x - originX, this.y, z - originZ, size, heading, this.slope, this.look, this.beast.joints.neck[0], tone, this.across);
    writeHold(this.beast, shown, this.stance, swish, herd.data, herd.bonesOf(slot));
  }
}
const shown: Hold = { trunk: 0, neck: 0, throat: 0, head: 0, down: 0 };

/** The shorter way round from one heading to another. */
function turnBetween(from: number, to: number): number {
  const d = (((to - from) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI);
  return d - Math.PI;
}

/** Those that are drawn with one version of a body. */
class Drawn {
  readonly mesh: Mesh<InstancedBufferGeometry>;
  private readonly slots = new InstancedBufferAttribute(new Float32Array(MOST + 1).fill(MOST), 1).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
  private count = 0;

  constructor(model: InstancedBufferGeometry, material: Material) {
    model.setAttribute('slot', this.slots);
    this.mesh = new Mesh(model, material);
    this.mesh.frustumCulled = false;
  }

  begin(): void {
    this.count = 0;
  }

  add(slot: number): void {
    this.slots.array[this.count++] = slot;
  }

  /** With none to draw, one of no size stands in for as long as shaders are being made. */
  end(rehearsing: boolean): void {
    this.mesh.visible = this.count > 0 || rehearsing;
    if (this.count === 0) this.slots.array[this.count++] = MOST;
    this.mesh.geometry.instanceCount = this.count;
    this.slots.needsUpdate = true;
  }
}

/** All herds of a world. Bodies are made here, which can be interrupted. */
export function* createGrazers(ground: Ground, terrain: Terrain, herds: readonly GrazingHerd[], textures: WorldTextures, sun: Sunshine) {
  const kinds: ReturnType<typeof createKind>[] = [];
  for (const { beast, coat } of ground.biome.livestock ?? []) {
    const own = herds.filter((herd) => herd.kind === beast);
    if (own.length === 0) continue;
    const near = yield* bodyOf(BEASTS[beast], true);
    const far = yield* bodyOf(BEASTS[beast], false);
    kinds.push(createKind(beast, coat, own, near, far, textures, sun));
  }
  const object = new Group();
  object.name = 'livestock';
  object.add(...kinds.flatMap((kind) => kind.meshes));
  // To find them from the browser's console.
  object.userData.herds = herds;
  const point: SurfacePoint = { y: 0, flatness: 1 };
  const heightAt = (x: number, z: number) => (terrain.surface(x, z, point) ? point.y : ground.height(x, z));
  let regroundIn = 0;
  let pictures = 0;
  return {
    object,
    light(next: Sunshine): void {
      pictures = 0;
      for (const kind of kinds) kind.light(next);
    },
    update(dt: number, rider: Vector3, eye: Vector3, tier: TierName): void {
      const reground = (regroundIn -= dt) < 0;
      if (reground) regroundIn = REGROUND;
      if (dt > 0) pictures++;
      for (const kind of kinds) kind.update(Math.min(dt, 0.1), rider, eye, tier, reground, heightAt, pictures < REHEARSAL);
    },
    dispose(): void {
      for (const kind of kinds) kind.dispose();
    },
  };
}

type Body = ReturnType<typeof bodyOf> extends Generator<void, infer G> ? G : never;

function createKind(name: BeastName, coat: Coat, own: readonly GrazingHerd[], near: Body, far: Body, textures: WorldTextures, sun: Sunshine) {
  const herd = new Herd(MOST + 1);
  const skin = createCoatMaterial(coat, herd, textures);
  let shadow = createShadowMaterial(herd, sun);
  const lists = { fine: new Drawn(shareGeometry(near), skin), plain: new Drawn(shareGeometry(far), skin), shadows: new Drawn(shareGeometry(far), shadow) };
  for (const { mesh } of [lists.fine, lists.plain]) mesh.receiveShadow = true;
  // After everything solid, whose colours it darkens.
  lists.shadows.mesh.renderOrder = 5;
  const all = Object.values(lists);
  const groups = own.map((group, i) => ({
    ...group, grazers: group.animals.map((animal, k) => new Grazer({ ...animal, size: animal.size * coat.size }, BEASTS[name], i * 64 + k)),
  }));
  return {
    meshes: all.map((list) => list.mesh),
    light(next: Sunshine): void {
      sun = next;
      shadow.dispose();
      shadow = createShadowMaterial(herd, sun);
      lists.shadows.mesh.material = shadow;
    },
    update(dt: number, rider: Vector3, eye: Vector3, tier: TierName, reground: boolean, heightAt: (x: number, z: number) => number, rehearsing: boolean): void {
      const originX = Math.round(rider.x / 1024) * 1024;
      const originZ = Math.round(rider.z / 1024) * 1024;
      for (const list of all) list.begin();
      let slot = 0;
      for (const group of groups) {
        if (Math.hypot(group.x - eye.x, group.z - eye.z) > SHOWN + 30) continue;
        for (const grazer of group.grazers) {
          if (slot >= MOST) break;
          const distance = Math.hypot(grazer.home.x - eye.x, grazer.home.z - eye.z);
          if (distance > SHOWN) continue;
          if (reground) grazer.regrounded();
          grazer.update(dt, rider, heightAt);
          grazer.write(herd, slot, originX, originZ);
          if (distance > SHRINKS_FROM) herd.shrink(slot, (SHOWN - distance) / (SHOWN - SHRINKS_FROM));
          (distance < FINE[tier] ? lists.fine : lists.plain).add(slot);
          if (distance < SHADOWS[tier]) lists.shadows.add(slot);
          slot++;
        }
      }
      for (const list of all) list.end(rehearsing);
      lists.shadows.mesh.visible &&= sun.ready();
      for (const { mesh } of all) mesh.position.set(originX, 0, originZ);
    },
    dispose(): void {
      for (const { mesh } of all) mesh.geometry.dispose();
      near.dispose();
      far.dispose();
      skin.dispose();
      shadow.dispose();
    },
  };
}
