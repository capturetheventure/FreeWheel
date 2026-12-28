import type { EventDispatcher, Object3D } from 'three/webgpu';

/**
 * Has three.js drop the shaders of everything in a scene that is hidden right
 * now. It makes new ones for another light, but only once a thing is drawn
 * again; until then a hidden link of the rider's chain would hold on to the
 * old light, and with it to the whole world of a road left long ago.
 */
export function forgetHidden(scene: Object3D): void {
  const visit = (object: Object3D, hidden: boolean) => {
    hidden ||= !object.visible;
    // What three.js listens to on whatever it has drawn. Drawing it again is fine.
    if (hidden) (object as unknown as EventDispatcher<{ dispose: object }>).dispatchEvent({ type: 'dispose' });
    for (const child of object.children) visit(child, hidden);
  };
  visit(scene, false);
}
