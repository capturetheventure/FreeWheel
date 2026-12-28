import {
  Color,
  DepthTexture,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  RenderTarget,
  Scene,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type BufferGeometry,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import type { WorldTextures } from '../textures';
import { createPortraitMaterial, PORTRAIT_GAP, type PortraitSheet } from './plantMaterials';
import type { TreeModel } from './treeModels';

export const VIEWS = 8;
const PIXELS = 384;
/** The largest texture that every GPU can hold. */
export const LARGEST = 4096;

/** Pixels across and up one portrait. Beyond ten species they have to be smaller to fit. */
export const portraitPixels = (species: number): number => Math.min(PIXELS, Math.floor(LARGEST / species));

/** Metres of width and height that a portrait shows. */
export function portraitSize(model: TreeModel): { width: number; height: number } {
  // Crowns of low plants reach well above their nominal height.
  if (!model.near.boundingBox) model.near.computeBoundingBox();
  const top = Math.min(model.near.boundingBox!.max.y, model.height * 1.3);
  return { width: model.radius * 2.12, height: Math.max(model.height * 1.04, top) };
}

/**
 * Pictures of some plants from all around, one below the other, drawn once from
 * the same models as up close, so that a distant tree is the tree it turns into.
 * They are empty until `drawn`.
 */
export function drawPortraits(
  renderer: WebGPURenderer,
  models: readonly TreeModel[],
  leaves: Texture[],
  textures: WorldTextures,
): PortraitSheet & { drawn: Promise<void>; draw(): Promise<void>; dispose(): void } {
  const pixels = portraitPixels(models.length);
  const [width, height] = [pixels * VIEWS, pixels * models.length];
  const createTarget = () =>
    new RenderTarget(width, height, {
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      generateMipmaps: true,
      // No multisampling: three.js (0.188) makes the mipmaps of a multisampled
      // target before it has resolved the picture, with WebGL 2.
      anisotropy: 2,
    });
  const targets = { color: createTarget(), normal: createTarget() };

  // All pictures are drawn in one pass; each is 1 x 1 in this scene.
  const camera = new OrthographicCamera(0, VIEWS, models.length, 0, 0, 400);
  camera.position.z = 200;

  /** What is in front of the camera, one view of each plant, and how to be rid of it all. */
  function arrange(what: 'color' | 'normal') {
    const scene = new Scene();
    const samples = new Scene();
    const discard: { dispose(): void }[] = [];
    models.forEach((model, row) => {
      const size = portraitSize(model);
      const geometry = single(model.near);
      const material = createPortraitMaterial(model, leaves[row]!, textures, what);
      discard.push(geometry, material);
      for (let view = 0; view < VIEWS; view++) {
        const frame = new Group();
        frame.position.set(view + 0.5, models.length - 1 - row + PORTRAIT_GAP, 0);
        frame.scale.set(1 / size.width, (1 - PORTRAIT_GAP) / size.height, 1);
        const mesh = new Mesh(geometry, material);
        mesh.frustumCulled = false;
        // What faces `view / VIEWS` of a turn from +x towards +z now faces the camera.
        mesh.rotation.y = (view / VIEWS - 0.25) * Math.PI * 2;
        (view === 0 ? samples : scene).add(frame.add(mesh));
      }
    });
    scene.add(samples);
    return { scene, samples, dispose: () => discard.forEach((thing) => thing.dispose()) };
  }

  /** Calls something with a sheet in place of the display. */
  function onto<T>(target: RenderTarget, work: () => T): T {
    const previousTarget = renderer.getRenderTarget();
    const clearColor = renderer.getClearColor(new Color());
    const clearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(target);
    try {
      return work();
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(clearColor, clearAlpha);
    }
  }

  let disposed = false;
  async function draw(): Promise<void> {
    // As large as a sheet, and of no use once they are drawn.
    const depth = new DepthTexture(width, height);
    const sheets = (['color', 'normal'] as const).map((what) => ({ target: targets[what], ...arrange(what) }));
    try {
      for (const { target } of sheets) target.depthTexture = depth;
      // In the background: waiting for the shaders of a sheet can take a second with
      // WebGL 2. One view of each will do, they are queued one by one.
      await Promise.all(sheets.map(({ target, samples }) => onto(target, () => renderer.compileAsync(samples, camera))));
      if (disposed) return;
      for (const { target, scene } of sheets) onto(target, () => renderer.render(scene, camera));
    } finally {
      for (const { target, dispose } of sheets) {
        dispose();
        target.depthTexture = null;
      }
      depth.dispose();
    }
  }
  const drawn = draw();
  // Whoever awaits it hears of a failure; until then nobody has to.
  drawn.catch(() => {});

  return {
    color: targets.color.texture,
    normal: targets.normal.texture,
    views: VIEWS,
    rows: models.length,
    drawn,
    /** Again, after the leaves' texture changed. */
    draw,
    dispose() {
      disposed = true;
      targets.color.dispose();
      targets.normal.dispose();
    },
  };
}

/** The model as one untransformed instance, which is what its material expects. */
function single(model: BufferGeometry): InstancedBufferGeometry {
  const geometry = shareGeometry(model);
  geometry.setAttribute('place', new InstancedBufferAttribute(new Float32Array([0, 0, 0, 1]), 4));
  geometry.setAttribute('vary', new InstancedBufferAttribute(new Float32Array([1, 0, 0.5, 1]), 4));
  geometry.instanceCount = 1;
  return geometry;
}

/** An instanced geometry using another one's vertices. */
export function shareGeometry(source: BufferGeometry): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(source.getIndex());
  for (const [name, attribute] of Object.entries(source.attributes)) {
    geometry.setAttribute(name, attribute);
  }
  return geometry;
}
