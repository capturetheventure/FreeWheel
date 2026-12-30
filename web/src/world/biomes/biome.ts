import type { Material, MeshStandardNodeMaterial, Node, Object3D, Vector3 } from 'three/webgpu';
import type { BiomeName } from '../../net/protocol';
import type { Route } from '../../route/route';
import type { Ground } from '../ground';
import type { Coast } from '../shoreline';
import type { Look, LookName } from '../look/looks';
import type { RoadsideSite, Stretch } from '../roadside/plan';
import type { SkyLight } from '../sky';
import type { WorldTextures } from '../textures';
import type { BeastName } from '../wildlife/beasts';

/**
 * Everything that makes one kind of landscape different from another. The rest
 * of the world knows how to build land, plants, roads and skies, and asks here
 * which ones. The route says which biome it goes through, see `biomes/index.ts`.
 */
export interface Biome {
  name: BiomeName;
  /** The land around a route, which runs between two heights above sea level. */
  land(route: Route, lowest: number, highest: number): Land;
  /** Things too large and too steep for the ground to make, like walls of rock. Can be interrupted. */
  landmarks?(ground: Ground, textures: WorldTextures, setting: Setting): Generator<void, Part>;
  groundMaterial(textures: WorldTextures, biome: Biome, setting: Setting): MeshStandardNodeMaterial;
  /** The water, where there is any. */
  sea?(textures: WorldTextures, ground: Ground): Sea;
  meadow: Meadow;
  flora: Flora;
  road: RoadStyle;
  roadside: Roadside;
  atmosphere: Atmosphere;
  /** Kangaroos, where they live. */
  wildlife?: Wildlife;
  /** Animals that graze beside the road and stay there. */
  livestock?: readonly Livestock[];
  looks: Record<LookName, Look>;
}

/** Something to put into the scene and to dispose of. */
export interface Part {
  object: Object3D;
  dispose(): void;
}

/**
 * Water that lies level over all land below a height. The terrain draws it: each
 * of its tiles that reaches down there once more with `material`, which puts its
 * points at the water's surface and knows from where they were how deep it is.
 */
export interface Sea extends Part {
  level: number;
  material: Material;
  /** Colour of the water towards the horizon along a ray. Land too far away to be drawn gives way to it. */
  beyond(ray: Node<'vec3'>): Node<'vec3'>;
  /** Another time of day: what there is to be mirrored. */
  light(sky: SkyLight): void;
  update(eye: Vector3): void;
}

/** What a ground material may need to know about the route. Heights above sea level. */
export interface Setting {
  start: number;
  treeline: number;
  /** Of the water, if there is any. */
  sea?: number;
}

// --- Land -----------------------------------------------------------------------

/**
 * Land before the road is built through it, as functions of the place. `base` is
 * the general height of the route around there and `away` the distance to it,
 * both smoothed.
 */
export interface Land {
  /** Where the water begins, if there is any. */
  shore?: Coast;
  /** Height above sea level where the last trees stand; infinite if trees grow everywhere. */
  treeline: number;
  height(x: number, z: number, base: number, away: number): number;
  /**
   * A slope the road runs along, if there is one: the height it adds `uphill`
   * metres above the road, or below it if negative. Which side is uphill follows
   * from the rest of the route.
   */
  hillside?(uphill: number): number;
  /** Steepest slope cut into the land above the road, rise over run. */
  cut: number;
  /**
   * How far the land gives way to the road beside it, 0 to 1: at 0 a road that
   * climbs faster than the land gets cuttings and embankments, at 1 none. The
   * first number is for land above the road, the second for land below.
   */
  ease: readonly [number, number];
  /**
   * By size of tile, metres: the distance to the road from which on tiles may be
   * that coarse. Only where the usual detail isn't enough, as for cliffs.
   */
  detail: Readonly<Record<number, number>>;
  /** Whether a square of land needs finer tiles than others so far from the road, as a shore does. */
  detailed?(x: number, z: number, size: number): boolean;
  /** How wooded a place is, 0 to 1. `flatness` is the vertical part of the normal. */
  wood(x: number, z: number, y: number, flatness: number, away: number): number;
  /** How much a place is farmland, 0 to 1. */
  farm(x: number, z: number, flatness: number, wood: number): number;
  /** How much of a place is loose stones, 0 to 1. */
  scree(x: number, z: number, y: number, away: number): number;
}

/** Colours of a meadow, and what becomes of them with height. */
export interface Meadow {
  green: readonly [number, number];
  dry: number;
  /** Colour of the turf above the trees. */
  high: number;
  flowers: readonly [number, number, number];
}

// --- Plants ---------------------------------------------------------------------

/** A place where something might grow. */
export interface PlantSpot {
  x: number;
  y: number;
  z: number;
  flatness: number;
  wood: number;
  farmed: number;
  /** 0 near the road, 1 further away, 2 far: there, plants stand for several. */
  zone: 0 | 1 | 2;
  /** Distance to the next spot. */
  spacing: number;
  ground: Ground;
  /** Numbers from 0 to 1 that belong to this spot. 1, 2 and 6 to 10 are taken. */
  random(salt: number): number;
}

export interface Flora {
  /** Which species grow here at all, by index, each once. Only these are ever grown and drawn; ten get portraits in full detail. */
  species: readonly number[];
  /** Metres between two spots, near the road, further away and far from it, where the usual are too wide for low plants to close up. */
  spacing?: readonly [number, number, number];
  /** Low plants close into one cover, which has to look closed from above too: their distant pictures lie back for whoever looks down. */
  carpet?: boolean;
  plant(spot: PlantSpot): { species: number; size: number } | null;
  /** Grass at a place: the share of it that grows, its height, and how much of a patch of flowers blooms. */
  turf(ground: Ground, x: number, y: number, z: number): { share: number; height: number; bloom: number };
}

// --- Road and roadside ------------------------------------------------------------

/** How a road is built and kept. All of it can be changed without touching the shader. */
export interface RoadStyle {
  /** Half the paved width, metres. Riders keep 1.7 m from the middle. */
  halfWidth: number;
  /** The side that is ridden on, where the signs stand too; the right if not said otherwise. */
  keeps?: 'left' | 'right';
  /** How old the surface looks: 0 all laid this year, 1 a mix of old and new, up to 1.5. */
  wear: number;
  /** How much of the surface is cracked: 0 none, 1 what goes with the wear, up to 2. */
  cracks: number;
  /** How often it was dug up and patched, relative to an ordinary road. */
  patches: number;
  /** Share of the road that has painted lines, 0 to 1. */
  centreLine: number;
  edgeLine: number;
  /** Stones on the shoulder, dark and light. */
  gravel: readonly [number, number];
  /** Where the road goes over bare earth, that colours all of it; elsewhere there is grass. */
  earth?: {
    /** Colour of what blows onto the asphalt. */
    dust: number;
    /** Of the ground that the shoulder turns into, dark and light: see `earthColor`. */
    verge: readonly [number, number];
    /** Of stretches sealed with local stone, and their share of the road. */
    chips: number;
    chipped: number;
  };
}

/** What keeps people on the road where it is a long way down. */
export type Barrier = 'steel' | 'kerb stones' | 'timber';

/** Posts, rails, fences and distance signs stand beside every road; this is the rest. */
export interface Roadside {
  barrier(rail: Stretch): Barrier;
  /** Whether there are fences and dry stone walls along open land; there are if not said otherwise. */
  enclosures?: boolean;
  /** Warnings of slopes: a red triangle, or a yellow diamond. */
  warnings?: 'triangle' | 'diamond';
  /** Marker posts with a black band round the reflector, or white ones with a red reflector. */
  posts?: 'banded' | 'plain';
  /** Whether slopes above the road are held back by masonry. */
  retainingWalls: boolean;
  /** Metres between the arrows round a bend. */
  chevrons: number;
  /** Colours of loose rocks and of dry stone walls. */
  stone: { rock: number; wall: number };
  /** Height above sea level from which on poles mark the road under the snow. */
  snowPoles(treeline: number): number;
  /** Signs of its own; they get the best places. */
  signs(site: RoadsideSite): void;
  /** Buildings. */
  settle(site: RoadsideSite): Generator<void, void>;
  /** Whatever else stands or lies about: planted trees, bales, rocks. */
  scatter(site: RoadsideSite): Generator<void, void>;
}

// --- Wildlife ---------------------------------------------------------------------

/** The kangaroos of a landscape, see `wildlife/`. */
export interface Wildlife {
  coat: Coat;
  /** How far from the middle of the road they feed, at least and at most, metres. */
  across: readonly [number, number];
  /** How far apart they flee, metres: over open land each its own way, through a thicket on one narrow track. */
  spread: number;
  /** Whether that is ground for them: dry, and neither rock nor water. */
  firm(ground: Ground, x: number, y: number, z: number): boolean;
}

/** Cows, sheep and emus, see `wildlife/herds.ts`. */
export interface Livestock {
  beast: BeastName;
  coat: Coat;
  /** How many stand together, at least and at most. */
  count: readonly [number, number];
  /** Metres along the route from one herd to the next. The same for all of a landscape. */
  every: readonly [number, number];
  /** No closer to the middle of the road, metres. */
  nearest: number;
  /** Whether they are only kept behind a fence or a wall. */
  fenced: boolean;
  /** Whether that is a place for them. `flatness` is the vertical part of the normal. */
  feeds(ground: Ground, x: number, y: number, z: number, flatness: number): boolean;
}

/** Colours of an animal. */
export interface Coat {
  /** Along the back, and those of one that is as different from it as they get. */
  back: readonly [number, number];
  belly: number;
  /** Forehead and bridge of the nose, and the stripe along the cheek. */
  face: number;
  cheek: number;
  /** Paws, toes, nose. */
  dark: number;
  /** Lower half of the tail. */
  tail: number;
  /** Relative to a red kangaroo: thickness of the body, and its size. */
  build: number;
  size: number;
  /** Colour of large patches. */
  patches?: number;
  /** Whether it has wool. */
  fleece?: boolean;
}

// --- Air --------------------------------------------------------------------------

/** The air as such, without mist: what makes distance look distant. */
export interface Atmosphere {
  /** Share of light lost per metre. */
  haze: number;
  /** Dust and vapour, per metre; whitens the sky towards the sun and the horizon. */
  mie: number;
  /** Height the sky is seen from: the higher, the deeper its blue. */
  eye: number;
  /** Sunlight thrown back up by the ground. */
  bounce: readonly [number, number, number];
  /** Heaped clouds in the sky, 1 for as many as over open country, veils of ice high above them, 0 to 1, and steps through the heaped ones: thin clouds need more. */
  clouds: { heaped: number; veils: number; steps: number };
  /** Dust and pollen that catch the light close by, 1 for as much as over a meadow. */
  pollen?: number;
  /** How dark the shadows of clouds are on the land, 0 to 1. */
  cloudShadow: number;
  /** Radius of the shadow map that hills are drawn into, metres, and whether they need one even with a high sun. */
  hills: { radius: number; always: boolean };
}
