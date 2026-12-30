import { DynamicDrawUsage, Group, InstancedBufferAttribute, Mesh, type InstancedBufferGeometry, type Material, type Vector3 } from 'three/webgpu';
import type { Ground } from '../ground';
import type { TierName } from '../look/quality';
import { shareGeometry } from '../plants/portraits';
import type { SurfacePoint, Terrain } from '../terrain';
import type { WorldTextures } from '../textures';
import { FAR, growingKangaroo, modelled, NEAR } from './body';
import { createCoatMaterial, createShadowMaterial, Herd, type Sunshine } from './coatMaterial';
import type { Mob } from './mobs';
import { Kangaroo } from './roo';

export { createGrazers } from './grazers';
export { planHerds } from './herds';
export { createPads, planMobs } from './mobs';

/** From so far on they are smaller than a few pixels: they shrink to nothing up to there. */
const SHOWN = 520;
const SHRINKS_FROM = 430;
/** Mobs that can be there at a time, with up to six in each. */
const MOBS = 4;
const MOST = MOBS * 6;
/** Up to where they are drawn in full detail, metres from the camera. */
const FINE: Record<TierName, number> = { high: 42, medium: 32, low: 18 };
/** Nobody rides that far in one frame. */
const JUMP = 40;
/** Seconds after which it is asked again how high the ground is: from afar it was drawn coarser. */
const REGROUND = 1.5;
/** Shadows are thrown up to here; further away nobody misses them. */
const SHADOWS = 170;

/** Some of the herd in one version of the body. */
class RooList {
  readonly mesh: Mesh<InstancedBufferGeometry>;
  private readonly slots: InstancedBufferAttribute;
  private count = 0;

  constructor(model: InstancedBufferGeometry, material: Material) {
    this.slots = new InstancedBufferAttribute(new Float32Array(MOST + 1).fill(MOST), 1).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    model.setAttribute('slot', this.slots);
    model.instanceCount = 1;
    this.mesh = new Mesh(model, material);
    this.mesh.frustumCulled = false;
  }

  begin(): void {
    this.count = 0;
  }

  add(slot: number): void {
    this.slots.array[this.count++] = slot;
  }

  end(): void {
    // One of no size is always there: its shaders are made with the world's, not when the first mob comes in sight.
    if (this.count === 0) this.slots.array[this.count++] = MOST;
    this.mesh.geometry.instanceCount = this.count;
    this.slots.needsUpdate = true;
  }
}

export type Kangaroos = ReturnType<typeof buildKangaroos>;

/** The kangaroos of a world. Their body is made here, which can be interrupted. */
export function* createKangaroos(ground: Ground, terrain: Terrain, mobs: readonly Mob[], textures: WorldTextures, sun: Sunshine) {
  const { coat } = ground.biome.wildlife!;
  const near = yield* growingKangaroo(coat.build, NEAR);
  const far = yield* growingKangaroo(coat.build, FAR);
  return buildKangaroos(ground, terrain, mobs, textures, sun, near, far);
}

type Body = ReturnType<typeof growingKangaroo> extends Generator<void, infer G> ? G : never;

function buildKangaroos(ground: Ground, terrain: Terrain, mobs: readonly Mob[], textures: WorldTextures, sun: Sunshine, near: Body, far: Body) {
  const { coat } = ground.biome.wildlife!;
  const herd = new Herd(MOST + 1);
  const rest = modelled();
  const skin = createCoatMaterial(coat, herd, textures);
  let shadow = createShadowMaterial(herd, sun);
  const lists = {
    fine: new RooList(shareGeometry(near), skin),
    plain: new RooList(shareGeometry(far), skin),
    shadows: new RooList(shareGeometry(far), shadow),
  };
  for (const { mesh } of [lists.fine, lists.plain]) mesh.receiveShadow = true;
  // After everything solid, whose colours it darkens.
  lists.shadows.mesh.renderOrder = 5;
  const all = Object.values(lists);
  const object = new Group();
  object.name = 'kangaroos';
  object.add(...all.map((list) => list.mesh));

  const herds = mobs.map((mob, i) => ({ mob, roos: mob.roos.map((roo, k) => new Kangaroo({ ...roo, size: roo.size * coat.size }, i * 8 + k)), shown: false }));
  type Shown = (typeof herds)[number];
  // To find them from the browser's console.
  object.userData.mobs = herds;
  let shown: Shown[] = [];
  let before: { x: number; z: number } | null = null;
  let regroundIn = 0;

  const point: SurfacePoint = { y: 0, flatness: 1 };
  const heightAt = (x: number, z: number) => (terrain.surface(x, z, point) ? point.y : ground.height(x, z));

  return {
    object,
    /** Has their shadows thrown by another sun. */
    light(next: Sunshine): void {
      sun = next;
      shadow.dispose();
      shadow = createShadowMaterial(herd, sun);
      lists.shadows.mesh.visible = sun.ready();
      lists.shadows.mesh.material = shadow;
    },
    update(dt: number, rider: Vector3, eye: Vector3, tier: TierName): void {
      const jumped = before !== null && Math.hypot(rider.x - before.x, rider.z - before.z) > JUMP;
      before = { x: rider.x, z: rider.z };
      const near: { herd: Shown; distance: number }[] = [];
      for (const herd of herds) {
        const distance = Math.hypot(herd.mob.x - rider.x, herd.mob.z - rider.z);
        const inSight = distance < SHOWN + 100;
        // Out of sight, or after a jump, they are simply where they belong.
        if (inSight ? jumped || !herd.shown : herd.shown) for (const roo of herd.roos) roo.reset();
        herd.shown = inSight;
        if (inSight) near.push({ herd, distance });
      }
      near.sort((a, b) => a.distance - b.distance);
      shown = near.slice(0, MOBS).map(({ herd }) => herd);

      const reground = (regroundIn -= dt) < 0;
      if (reground) regroundIn = REGROUND;
      const originX = Math.round(rider.x / 1024) * 1024;
      const originZ = Math.round(rider.z / 1024) * 1024;
      for (const list of all) list.begin();
      let slot = 0;
      for (const { roos } of shown) {
        let startled = false;
        for (const roo of roos) {
          if (reground) roo.regrounded();
          if (roo.update(Math.min(dt, 0.1), rider, heightAt)) startled = true;
        }
        if (startled) for (const roo of roos) roo.startle();
        for (const roo of roos) {
          const own = slot++;
          const distance = Math.hypot(roo.x - eye.x, roo.z - eye.z);
          if (distance > SHOWN) continue;
          roo.write(herd, own, originX, originZ, rest);
          if (distance > SHRINKS_FROM) herd.shrink(own, (SHOWN - distance) / (SHOWN - SHRINKS_FROM));
          (distance < FINE[tier] ? lists.fine : lists.plain).add(own);
          if (distance < SHADOWS) lists.shadows.add(own);
        }
      }
      for (const list of all) list.end();
      lists.shadows.mesh.visible = sun.ready();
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
