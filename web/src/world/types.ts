import type { Camera, Scene, Vector3, WebGPURenderer } from 'three/webgpu';
import type { Route } from '../route/route';
import type { LookName } from './look/looks';
import type { TierName } from './look/quality';
import type { WorldSettings } from './look/settings';
import type { Shoreline } from './shoreline';
import type { Supplies } from './supplies';

/**
 * Scene coordinates, used everywhere: 1 unit = 1 metre, x = east, y = up
 * (elevation above sea level), z = south. North is -z.
 */

export interface SunPosition {
  /** Degrees above the horizon, 3 to 85. Light, sky and haze colours follow from it. */
  elevationDeg: number;
  /** Degrees clockwise from north. */
  bearingDeg: number;
}

export interface WorldOptions extends Omit<WorldSettings, 'quality'> {
  /** Already initialised (`await renderer.init()`). */
  renderer: WebGPURenderer;
  scene: Scene;
  camera: Camera;
  /** Shared by all worlds of a renderer, see `createSupplies`. */
  supplies: Supplies;
  route: Route;
  /** Where on the route the rider will be. The world is complete around there first. */
  at: number;
  /** Told now and then how much of the building is done, from 0 to 1. */
  onProgress?: (share: number) => void;
}

export interface WorldFrame {
  /** Seconds since the previous frame. */
  dt: number;
  /** Where the rider's wheels touch the road. */
  riderPosition: Vector3;
  cameraPosition: Vector3;
}

/**
 * Everything around the rider: road, ground, sky, light, fog. Built for one
 * route; a new route means creating another and then disposing this one. It is
 * not in the scene until it enters, so two can exist while one is replaced.
 */
export interface World {
  /**
   * Puts it into the scene and compiles its shaders in the background: call it
   * between frames, show something else, and don't `render` until it is done.
   */
  enter(): Promise<void>;
  /** Takes it out of the scene again. */
  leave(): void;
  /**
   * Height of the bare ground, for keeping cameras and objects above it. Where
   * there is water, that of its surface: a camera must not dive.
   */
  groundHeight(x: number, z: number): number;
  /**
   * How much of the way from the rider to a camera is free of trees and bushes,
   * as a share of it. For cameras up to some 15 m away.
   */
  freeSight(rider: Vector3, camera: Vector3): number;
  /**
   * Height of the asphalt above the route's elevation, `across` metres right of
   * the centre line. Within centimetres of 0: a road isn't as even as a route.
   */
  roadHeight(distance: number, across: number): number;
  /** Where riders keep to, metres right of the centre line: less than 0 where they ride on the left. */
  readonly ridingLine: number;
  /** By how much the picture is brightened or darkened. What shines by itself needs to know. */
  exposure(): number;
  /** Whether the road is coarse chip seal there, which can be heard. */
  isChipped(distance: number): boolean;
  /** Where the sea is from there, which can be heard too. Not in every landscape. */
  shoreline?(distance: number): Shoreline;
  update(frame: WorldFrame): void;
  /**
   * Another time of day over the same land. Sky, light and shadows are made
   * again. What was said about `enter` applies here too.
   */
  setLook(look: LookName, onProgress?: (share: number) => void): Promise<void>;
  /** Another amount of detail. */
  setTier(tier: TierName): void;
  /** Draws the scene to the canvas, with everything a lens and film would do to it. */
  render(camera: Camera): void;
  /** Leaves the scene and frees its GPU memory. */
  dispose(): void;
}
