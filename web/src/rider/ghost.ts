import { MeshBasicNodeMaterial, SkinnedMesh, type Object3D, type Scene } from 'three/webgpu';
import { mix, normalView, normalWorld, positionViewDirection, uniform, vec3 } from 'three/tsl';
import { createRider } from './rider';
import type { Rider, RiderFrame } from './types';
import type { BodySize } from './rig/body';

/**
 * Linear light, in film units (see `World.exposure`). The cold tone tells it apart from bright
 * sand and pale concrete, the outline from a dark wood.
 */
const BODY = [0.07, 0.27, 0.78] as const;
const RIM = [0.85, 1.05, 1.25] as const;
/** How much is seen of it where one looks straight at it, and along its outline. */
const MIDDLE = 0.62;
const OUTLINE = 0.95;
/** After everything else that is see-through. */
const LAST = 100;

export interface Ghost extends Pick<Rider, 'ready' | 'update' | 'setBody' | 'dispose'> {
  /**
   * How much of it is seen, from 0 to 1. At 0 it isn't drawn at all, and costs nothing.
   * It shines by itself, as brightly as it takes to look the same at any `exposure`.
   */
  fade(amount: number, exposure: number): void;
  /**
   * Has it drawn although nothing of it is seen, so that its shaders are made together with
   * the world's. Until the next `fade`.
   */
  rehearse(): void;
}

/**
 * A rider of the same build, pale and see-through and without a shadow.
 *
 * What is behind its own surface must not show, or legs, frame and belly would make a tangle.
 * So it is drawn twice: first its depth alone, then its colour where it is in front.
 * It does without the thin things, chain and spokes, which only flickered in it.
 */
export function createGhost(options: { scene: Scene; body?: Partial<BodySize> }): Ghost {
  const amount = uniform(0);
  const light = uniform(1);
  const depth = new MeshBasicNodeMaterial({ transparent: true, colorWrite: false, fog: false });
  // A hair further away, so that the colour that follows is never behind it.
  Object.assign(depth, { name: 'ghost depth', polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  // Lit by the world it would be a grey dummy by day and a brown one at sunset.
  const veil = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  veil.name = 'ghost';
  const edge = normalView.dot(positionViewDirection).abs().oneMinus().pow(1.5);
  // A little brighter from above, or the body would be flat.
  const form = normalWorld.y.mul(0.35).add(0.75);
  veil.colorNode = mix(vec3(...BODY).mul(form), vec3(...RIM), edge).mul(light);
  veil.opacityNode = mix(MIDDLE, OUTLINE, edge).mul(amount);

  const cover = (parts: Object3D) => {
    const bodies: SkinnedMesh[] = [];
    const thin: Object3D[] = [];
    parts.traverse((part) => {
      if (part instanceof SkinnedMesh) bodies.push(part);
      else if ('isMesh' in part) thin.push(part);
    });
    for (const part of thin) part.removeFromParent();
    for (const body of bodies) {
      body.material = veil;
      body.castShadow = body.receiveShadow = false;
      body.renderOrder = LAST + 1;
      const before = new SkinnedMesh(body.geometry, depth);
      before.name = `${body.name} depth`;
      before.bindMode = body.bindMode;
      before.bind(body.skeleton, body.bindMatrix);
      before.boundingSphere = body.boundingSphere;
      before.renderOrder = LAST;
      body.add(before);
    }
  };
  // Not in step with the rider beside it.
  const rider = createRider({ ...options, seed: 5, cover });
  rider.object.name = 'ghost';
  rider.object.visible = false;

  return {
    ready: rider.ready,
    update: (frame: RiderFrame) => rider.update(frame),
    setBody: (body) => rider.setBody(body),
    fade(share, exposure) {
      amount.value = share;
      light.value = 1 / exposure;
      rider.object.visible = share > 0;
    },
    rehearse() {
      amount.value = 0;
      rider.object.visible = true;
    },
    dispose() {
      rider.dispose();
      depth.dispose();
      veil.dispose();
    },
  };
}
