import type { Object3D } from 'three/webgpu';
import type { BoneMap } from './boneNames';
import { readGltfBody, type GltfBody } from './gltfBody';

const files = new Map<string, Promise<Object3D>>();

/** Loads a rigged glTF or GLB once per address, however many riders wear it. */
export async function loadGltfBody(
  url: string,
  heightM: number,
  build: number,
  boneMap?: BoneMap,
): Promise<GltfBody> {
  let file = files.get(url);
  if (!file) {
    file = load(url);
    files.set(url, file);
    file.catch(() => files.delete(url)); // so that a later rider can try again
  }
  return readGltfBody(await file, heightM, build, boneMap);
}

async function load(url: string): Promise<Object3D> {
  // Only downloaded when a model is asked for.
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    import('three/addons/libs/meshopt_decoder.module.js'),
  ]);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return (await loader.loadAsync(url)).scene;
}
