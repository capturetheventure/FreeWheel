import type { DataTexture, Texture } from 'three/webgpu';
import { clamp } from './noise';
import { setCutout, SIZE, type Foliage, type WorldTextures } from './textures';
import type { SunPosition } from './types';

/**
 * Real photographs in place of generated textures. Everything here is optional:
 * the world is complete without it, starts with the generated versions, and
 * swaps in what has loaded. To use one, put the file under `web/public/world/`
 * (below 1 MB, licence allowing redistribution) and name it here.
 */
export interface WorldAssets {
  /** An equirectangular `.hdr`, whole (2:1) or cropped to the half above the horizon (4:1). */
  sky?: {
    url: string;
    /**
     * Where the sun is in the picture: the light must come from there. The middle
     * of the picture is east, its quarter points north (left) and south (right).
     */
    sun: SunPosition;
    /** Scales the picture's brightness to the scene's. */
    brightness: number;
  };
  /** Tiling photographs. Only their brightness is used; colours stay the materials' own. */
  surfaces?: Partial<
    Record<'asphalt' | 'gravel' | 'turf' | 'rock' | 'bark', { color: string; normal: string }>
  >;
  /** A spray of leaves on a transparent background, growing upwards from the bottom middle. */
  leaves?: Partial<Record<Foliage, string>>;
}

export const ASSETS: WorldAssets = {};

interface Targets {
  textures: WorldTextures;
  leaves: Record<Foliage, DataTexture>;
  leavesChanged(): void;
  sky(photo: Texture, brightness: number): void;
  /** Whether the world is gone by now. */
  cancelled(): boolean;
}

/** A file that fails to load leaves its generated version in place. */
export async function loadAssets(assets: WorldAssets, targets: Targets): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const [name, { color, normal }] of Object.entries(assets.surfaces ?? {})) {
    const texture = targets.textures[name as keyof NonNullable<WorldAssets['surfaces']>];
    jobs.push(
      Promise.all([readPixels(color, texture.image.width), readPixels(normal, texture.image.width)]).then(([colors, normals]) => {
        if (targets.cancelled()) return;
        texture.image.data!.set(packSurface(colors, normals));
        texture.needsUpdate = true;
      }),
    );
  }

  const leaves = Object.entries(assets.leaves ?? {}).map(async ([name, url]) => {
    const pixels = await readPixels(url);
    if (!targets.cancelled()) setCutout(targets.leaves[name as Foliage], packLeaves(pixels));
  });
  if (leaves.length > 0) {
    jobs.push(
      Promise.all(leaves).then(() => {
        if (!targets.cancelled()) targets.leavesChanged();
      }),
    );
  }

  if (assets.sky) {
    const { url, brightness } = assets.sky;
    jobs.push(
      import('three/addons/loaders/HDRLoader.js').then(async ({ HDRLoader }) => {
        const photo = await new HDRLoader().loadAsync(url);
        if (!targets.cancelled()) targets.sky(photo, brightness);
        photo.dispose();
      }),
    );
  }

  for (const result of await Promise.allSettled(jobs)) {
    if (result.status === 'rejected') {
      console.warn('[freewheel] a world asset failed to load; keeping the generated one', result.reason);
    }
  }
}

async function readPixels(url: string, size = SIZE): Promise<Uint8ClampedArray> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  // Rows of generated textures go up, those of images down.
  context.translate(0, size);
  context.scale(1, -1);
  context.drawImage(image, 0, 0, size, size);
  return context.getImageData(0, 0, size, size).data;
}

/**
 * Photograph and normal map (OpenGL style, green up) in the layout of
 * `WorldTextures`: slope, brightness around 0.5, and depth from the darkest parts.
 */
export function packSurface(colors: ArrayLike<number>, normals: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(colors.length);
  let sum = 0;
  for (let i = 0; i < colors.length; i += 4) sum += luminance(colors, i);
  const average = Math.max(sum / (colors.length / 4), 1);
  for (let i = 0; i < colors.length; i += 4) {
    const relative = luminance(colors, i) / average;
    out[i] = normals[i]!;
    out[i + 1] = normals[i + 1]!;
    out[i + 2] = clamp(relative * 0.5, 0, 1) * 255;
    out[i + 3] = clamp(relative - 0.35, 0, 1) * 255;
  }
  return out;
}

/** Red is brightness, green the shift of hue towards yellow. */
export function packLeaves(pixels: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]!;
    // Transparent pixels get an average leaf's values, or edges would be rimmed in black.
    out[i] = alpha < 8 ? 115 : clamp(luminance(pixels, i) * 1.6, 0, 255);
    out[i + 1] = alpha < 8 ? 128 : clamp((pixels[i]! / Math.max(pixels[i + 1]!, 1)) * 160, 0, 255);
    // Generated leaves say here how each one hangs; a photo has its own light.
    out[i + 2] = 128;
    out[i + 3] = alpha;
  }
  return out;
}

function luminance(pixels: ArrayLike<number>, i: number): number {
  return 0.21 * pixels[i]! + 0.72 * pixels[i + 1]! + 0.07 * pixels[i + 2]!;
}
