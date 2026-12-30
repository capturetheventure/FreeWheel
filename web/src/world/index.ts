import { uniform } from 'three/tsl';
import { Group, Vector3, type Mesh } from 'three/webgpu';
import { ASSETS, loadAssets } from './assets';
import { createGround } from './ground';
import { forgetHidden } from './hidden';
import { ValleyClouds } from './look/clouds';
import { Mist } from './look/air';
import { DEFAULT_LOOK, type LookName } from './look/looks';
import { Picture } from './look/picture';
import { TIERS, type TierName } from './look/quality';
import { createRoad } from './road';
import { ridingLine, roadHeight } from './road/shape';
import { createSky, SKY_SLICES } from './sky';
import { shorelineOf } from './shoreline';
import { inSlices, slices, type Pause } from './slices';
import { createTerrain } from './terrain';
import { createGrass } from './plants/grass';
import { createRoadside } from './roadside';
import { createObstacles, PAUSES_PER_KM, planRoadsideInSteps } from './roadside/plan';
import { createParticles } from './particles';
import { createStock } from './plants/stock';
import { createTrees } from './plants/trees';
import type { World, WorldOptions } from './types';
import { createGrazers, createKangaroos, createPads, planHerds, planMobs } from './wildlife';

export { QualityGovernor } from './look/quality';
export type { LookName } from './look/looks';
export { worldSettings } from './look/settings';
export { slices } from './slices';
export { createSupplies, type Supplies } from './supplies';
export type { World, WorldFrame, WorldOptions } from './types';

/**
 * Takes a second or two, but holds up the page only for moments. If it fails or
 * `pause` throws, nothing of it is left.
 */
export async function createWorld(options: WorldOptions, pause: Pause): Promise<World> {
  const made: { dispose(): void }[] = [];
  /** Remembers to dispose of something. */
  const keep = <T extends { dispose(): void }>(thing: T): T => {
    made.push(thing);
    return thing;
  };
  const dispose = () => {
    for (const thing of made.reverse()) thing.dispose();
    made.length = 0;
  };
  try {
    return await build(options, pause, keep, dispose);
  } catch (error) {
    dispose();
    throw error;
  }
}

async function build(
  { renderer, scene, camera, supplies, route, at, look, sun: givenSun, onProgress }: WorldOptions,
  pause: Pause,
  keep: <T extends { dispose(): void }>(thing: T) => T,
  dispose: () => void,
): Promise<World> {
  const { textures } = supplies;
  const root = new Group();
  root.name = 'world';
  let lookName: LookName = look ?? DEFAULT_LOOK;
  let tier: TierName = 'high';

  const ground = createGround(route);
  const { biome } = ground;
  const sea = biome.sea ? keep(biome.sea(textures, ground)) : undefined;
  // Takes long, but mostly in workers: by the time the rest is there, it is as well.
  const landmarks = biome.landmarks
    ? keep(alongside(biome.landmarks(ground, textures, { start: route.sample(0).elevation, treeline: ground.treeline, ...(sea && { sea: sea.level }) }), pause))
    : null;
  // Before the sky: with WebGL 2, the first sheet would wait until the GPU is done with that.
  const stock = keep(await createStock(renderer, biome.flora.species, supplies, pause));
  // Little of the work on a short route, and most of it on a very long one.
  const km = route.length / 1000;
  const planning = km / (km + 80);
  let steps = 0;
  const plan = await inSlices(planRoadsideInSteps(route, ground), () => {
    onProgress?.(planning * Math.min(++steps / (km * PAUSES_PER_KM), 1));
    return pause();
  });
  /** How much of what comes after planning is done, 0 to 1. */
  const tell = (share: number) => onProgress?.(planning + (1 - planning) * share);
  const obstacles = createObstacles(plan);
  const mobs = await inSlices(planMobs(route, ground, obstacles), pause);
  const herds = await inSlices(planHerds(route, ground, obstacles, plan, mobs), pause);
  obstacles.onPad = createPads([...mobs, ...herds]);
  const plants = { viewer: uniform(new Vector3()), time: uniform(0), toSun: uniform(new Vector3()) };

  /** Light and lens: everything that is different at another time of day. */
  const createLight = async (name: LookName, pause: Pause, tell: (share: number) => void) => {
    const look = biome.looks[name];
    // A photographed sky brings its own sun.
    const sun = ASSETS.sky?.sun ?? givenSun ?? look.sun;
    const mist = new Mist(route, look.air);
    let drawn = 0;
    // The sky is what takes long, and it pauses once for each of its slices.
    const sky = await createSky(renderer, textures, sun, biome.atmosphere, mist, look, () => {
      tell(Math.min(++drawn / SKY_SLICES, 1));
      return pause();
    }, sea?.beyond);
    const picture = new Picture(renderer, look, sky.sunlight, mist, (depth) =>
      look.air.bank ? new ValleyClouds(depth, route, look.air.bank, textures.noise, sky.cloudColour) : null,
    );
    const particles = createParticles(ground, plan.avenues, sky.sunlight, plants, look);
    let disposed = false;
    if (ASSETS.sky) {
      void loadAssets(
        { sky: ASSETS.sky },
        {
          textures, leaves: supplies.leaves, leavesChanged: () => {},
          sky: (photo, brightness) => sky.usePhoto(photo, brightness), cancelled: () => disposed,
        },
      );
    }
    return {
      sky,
      picture,
      particles,
      objects: [sky.object, particles.object],
      dispose() {
        disposed = true;
        for (const part of [particles, picture, sky]) part.dispose();
      },
    };
  };
  let light = await createLight(lookName, pause, (share) => tell(0.45 * share));
  // Another one by the time the world is disposed of, perhaps.
  keep({ dispose: () => light.dispose() });
  plants.toSun.value.copy(light.sky.toSun);
  sea?.light(light.sky);

  await pause();
  const road = keep(await inSlices(createRoad(route, textures, biome, ground.treeline, biome.looks[lookName].damp, plan.decks), pause));
  await pause();
  const groundMaterial = keep(
    biome.groundMaterial(textures, biome, {
      start: route.sample(0).elevation,
      treeline: ground.treeline,
      ...(sea && { sea: sea.level }),
    }),
  );
  const terrain = keep(createTerrain(ground, groundMaterial, sea));
  const roadside = keep(createRoadside(route, ground, plan, textures));
  const trees = keep(createTrees(ground, terrain, obstacles, textures, stock, plants, plan.avenues));
  const grass = keep(createGrass(ground, terrain, obstacles, textures, plants));
  const kangaroos = mobs.length > 0 ? keep(await inSlices(createKangaroos(ground, terrain, mobs, textures, light.sky.sunlight), pause)) : null;
  const grazers = herds.length > 0 ? keep(await inSlices(createGrazers(ground, terrain, herds, textures, light.sky.sunlight), pause)) : null;
  const parts = [road, terrain, roadside, trees, grass, ...(landmarks ? [await landmarks.made] : []), ...(sea ? [sea] : []), ...(kangaroos ? [kangaroos] : []), ...(grazers ? [grazers] : [])];
  root.add(...parts.map((part) => part.object), ...light.objects);

  const versions = { middle: 0, far: 0 };
  /** Brings the land up to date with where the rider and the camera are. */
  const follow = (rider: Vector3, eye: Vector3, dt = 0) => {
    const { sky } = light;
    sky.update(rider, eye);
    sea?.update(eye);
    terrain.update({ riderPosition: rider });
    trees.update(rider, sky.lastCamera(), sky.shadows);
    grass.update(eye);
    roadside.update(rider);
    kangaroos?.update(dt, rider, eye, tier);
    grazers?.update(dt, rider, eye, tier);
    versions.middle = trees.versions.middle + roadside.version;
    versions.far = trees.versions.far + roadside.version;
    sky.shadows.draw(versions);
  };

  const start = route.sample(at);
  const rider = new Vector3(start.east, start.elevation, -start.north);
  await inSlices(terrain.outline(rider.x, rider.z), pause);
  let left = 0.4;
  do {
    tell(0.9 - (left *= 0.96));
    follow(rider, rider);
    await pause();
  } while (!(terrain.ready(rider.x, rider.z) && trees.ready() && grass.ready() && roadside.ready(rider)));
  await stock.portraits.drawn;

  /** Until so many pictures were taken, one of each thing is drawn even if it is out of sight. */
  let rehearsing = 0;
  let endRehearsal = () => {};
  /** Shaders are made for what is drawn: later, the first of a kind would hold up the ride. */
  const prepare = async () => {
    endRehearsal();
    endRehearsal = showOneOfEach(root);
    rehearsing = REHEARSALS;
    await light.picture.prepare(scene, camera, TIERS[tier]);
  };

  let entered = false;
  const leave = () => {
    entered = false;
    scene.remove(root);
    light.sky.leave(scene);
  };
  return {
    async enter() {
      entered = true;
      scene.add(root);
      light.sky.enter(scene);
      await prepare();
    },
    leave,
    groundHeight: sea ? (x, z) => Math.max(ground.height(x, z), sea.level) : ground.height,
    freeSight: trees.freeSight,
    roadHeight: (distance, across) => roadHeight(route, distance, across),
    ridingLine: ridingLine(biome.road),
    exposure: () => biome.looks[lookName].exposure,
    isChipped: road.isChipped,
    ...(ground.land.shore && { shoreline: shorelineOf(route, ground.land.shore) }),
    update({ dt, riderPosition, cameraPosition }) {
      plants.viewer.value.copy(cameraPosition);
      plants.time.value += dt;
      follow(riderPosition, cameraPosition, dt);
      light.particles.update(riderPosition, cameraPosition, TIERS[tier].particles);
    },
    async setLook(next, onProgress) {
      if (next === lookName) return;
      const before = light;
      light = await createLight(next, slices(), (share) => onProgress?.(0.9 * share));
      lookName = next;
      root.remove(...before.objects);
      root.add(...light.objects);
      if (entered) {
        before.sky.leave(scene);
        light.sky.enter(scene);
      }
      before.dispose();
      forgetHidden(scene);
      plants.toSun.value.copy(light.sky.toSun);
      sea?.light(light.sky);
      kangaroos?.light(light.sky.sunlight);
      grazers?.light(light.sky.sunlight);
      road.setDamp(biome.looks[next].damp);
      if (entered) await prepare();
    },
    setTier(next) {
      tier = next;
    },
    render(camera) {
      light.picture.take(scene, camera, TIERS[tier]);
      if (rehearsing > 0 && --rehearsing === 0) endRehearsal();
    },
    dispose() {
      leave();
      dispose();
      forgetHidden(scene);
    },
  };
}

/** Work that goes on beside other work. Disposing of it gives it up, or frees what it made. */
function alongside<T extends { dispose(): void }>(work: Generator<void, T>, pause: Pause) {
  let over = false;
  const made = inSlices(work, async () => {
    if (over) throw new Error('given up');
    await pause();
  });
  // Whoever awaits it hears of a failure; until then nobody has to.
  made.catch(() => {});
  return {
    made,
    dispose() {
      over = true;
      void made.then((thing) => thing.dispose(), () => {});
    },
  };
}

/** Pictures of a new world before anybody sees it: shadows and lit air need two. */
const REHEARSALS = 3;

/**
 * Has one mesh of each material and kind of shadow drawn wherever the camera
 * looks, until the returned function is called.
 */
export function showOneOfEach(root: Group): () => void {
  const seen = new Set<string>();
  const shown: Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.frustumCulled) return;
    const kind = `${[mesh.material].flat().map(({ id }) => id)} ${mesh.layers.mask}`;
    if (seen.has(kind)) return;
    seen.add(kind);
    mesh.frustumCulled = false;
    shown.push(mesh);
  });
  return () => {
    for (const mesh of shown.splice(0)) mesh.frustumCulled = true;
  };
}
