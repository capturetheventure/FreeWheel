import type { Object3D, Scene, Vector3 } from 'three/webgpu';
import type { Kit } from './kit';
import type { BoneMap } from './gltf/boneNames';
import type { BodySize } from './rig/body';

export interface RiderOptions {
  scene: Scene;
  /** What differs from the default kit. */
  kit?: Partial<Kit>;
  /** Sizes the rider, and the bike to fit. */
  body?: Partial<BodySize>;
  /**
   * A rigged glTF body to wear instead of the built-in one. The built-in one
   * rides until it has loaded, and keeps riding if it can't be used. See
   * gltf/README.md for what the file must contain.
   */
  modelUrl?: string;
  /** For a model whose bones the loader doesn't recognise. */
  boneMap?: BoneMap;
  /** Any number. Riders with different ones don't pedal or look round in step. */
  seed?: number;
  /** Told of every body and bike before it is seen, to draw them in another way (see ghost.ts). */
  cover?: (parts: Object3D) => void;
}

/** The rider's pose for one frame. Scene coordinates; see world/types.ts. */
export interface RiderFrame {
  /** Seconds since the previous frame. */
  dt: number;
  /** On the road surface, midway between the wheels. */
  position: Vector3;
  /** Direction of travel, radians clockwise from north. */
  heading: number;
  /** Rise over run of the road. */
  gradient: number;
  /** Change of heading per metre; positive turns right. */
  curvature: number;
  /** Metres rolled since the previous frame. The wheels turn by this, so they can't slip. */
  travelled: number;
  speedMps: number;
  cadenceRpm: number;
  powerW: number;
  /**
   * The power this rider can hold for an hour, in watts. How hard they look to
   * be working is relative to it. 200 if left out or not above 0; may change from frame to frame.
   */
  ftpW?: number;
}

export interface Rider {
  /**
   * Building a rider takes a moment, in which the page stays responsive. Until
   * this resolves nothing of it is in the scene; then all of it is, at once.
   */
  ready: Promise<void>;
  /** All of it, for whoever wants to hide it. */
  readonly object: Object3D;
  update(frame: RiderFrame): void;
  /** Dresses the rider anew, all at once and from the next frame on. As in `RiderOptions`. */
  setKit(kit: Partial<Kit>): void;
  /**
   * Makes the body anew, and the bike to fit. The old one rides on until the new
   * one is there. A body from a file keeps the size it was loaded in.
   */
  setBody(body: Partial<BodySize>): Promise<void>;
  /** Removes everything it added to the scene and frees its GPU memory. */
  dispose(): void;
}
