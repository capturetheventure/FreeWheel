import { Group } from 'three/webgpu';
import { createBike, type Bike } from './bike/bike';
import { createFigure, createHelmet, type Figure } from './figure/figure';
import { loadGltfBody } from './gltf/loadGltfBody';
import { DEFAULT_KIT, type Kit } from './kit';
import { DEFAULT_BODY, measureBody, type BodyMeasurements, type BodySize } from './rig/body';
import { fitBike, type BikeFit } from './rig/bikeFit';
import { RiderMotion } from './rig/motion';
import { createPose, solvePose } from './rig/pose';
import type { Rider, RiderFrame, RiderOptions } from './types';

/**
 * A rider on a road bike. Each frame, telemetry becomes motion
 * (rig/motion.ts), motion becomes a pose (rig/pose.ts), and the pose moves the
 * bones of a body (figure/, or gltf/ for one from a file).
 */
export function createRider(options: RiderOptions): Rider {
  const { scene, seed = 0, modelUrl, boneMap, cover } = options;
  let kit: Kit = { ...DEFAULT_KIT, ...options.kit };
  const size = { ...DEFAULT_BODY, ...options.body };

  // `root` stands on the road (position, heading, pitch); `lean` tips over
  // about the line between the tyres' contact points.
  const root = new Group();
  root.name = 'rider';
  root.rotation.order = 'YXZ';
  const lean = new Group();
  root.add(lean);
  scene.add(root);

  const motion = new RiderMotion(seed);
  const pose = createPose();

  /** Puts a body, and the bike that fits it, in place of what is there. */
  const mount = (body: BodyMeasurements, fit: BikeFit, bike: Bike, figures: Figure[]) => {
    mounted?.dispose();
    lean.add(bike.group, ...figures.map((figure) => figure.object));
    cover?.(lean);
    mounted = {
      pose() {
        bike.group.rotation.z = motion.pose.bikeRoll;
        bike.update(motion);
        solvePose(body, fit, motion.pose, pose);
        for (const figure of figures) figure.apply(pose);
      },
      wear() {
        for (const part of [bike, ...figures]) part.wear(kit);
      },
      dispose() {
        bike.dispose();
        for (const figure of figures) figure.dispose();
      },
    };
    mounted.wear(); // it may have been chosen while they were made
    mounted.pose();
  };
  let mounted: { pose(): void; wear(): void; dispose(): void } | undefined;
  let disposed = false;

  /** `wanted` is asked again once everything is made. */
  const build = async (
    body: BodyMeasurements,
    makeFigures: () => Promise<Figure[]>,
    wanted: () => boolean,
  ) => {
    const fit = fitBike(body);
    const bike = await createBike(fit, JSON.stringify(body), kit);
    const figures = await makeFigures();
    if (wanted()) mount(body, fit, bike, figures);
    else for (const part of [bike, ...figures]) part.dispose();
  };

  /** The size asked for last. */
  let latest = size;
  const buildOwn = (size: BodySize, wanted: () => boolean) => {
    const measured = measureBody(size);
    return build(measured, async () => [await createFigure(measured, kit)], wanted);
  };
  // The body from the file may be quicker, and is the one to keep. The same
  // goes for one of another size.
  const ready = buildOwn(size, () => !disposed && !mounted);

  if (modelUrl !== undefined) {
    loadGltfBody(modelUrl, size.heightM, size.build, boneMap).then(async (body) => {
      if (disposed) return;
      await build(body.measurements, async () => {
        const figures = [body.createFigure(kit)];
        if (!body.hasHelmet) figures.push(await createHelmet(body.measurements, kit));
        return figures;
      }, () => !disposed);
    }).catch((error: unknown) => {
      console.warn(`[freewheel] can't use the rider model ${modelUrl}:`, error);
    });
  }

  return {
    ready,
    object: root,
    update(frame: RiderFrame) {
      motion.update(frame);
      root.position.copy(frame.position);
      root.rotation.set(Math.atan(frame.gradient), -frame.heading, 0);
      lean.rotation.z = -motion.lean; // positive lean is to the right: the top goes to +x
      mounted?.pose();
    },
    setKit(change) {
      kit = { ...DEFAULT_KIT, ...change };
      mounted?.wear();
    },
    async setBody(body) {
      if (modelUrl !== undefined) return;
      const next = (latest = { ...DEFAULT_BODY, ...body });
      await buildOwn(next, () => !disposed && next === latest);
    },
    dispose() {
      disposed = true;
      scene.remove(root);
      mounted?.dispose();
    },
  };
}
