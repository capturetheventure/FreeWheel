/**
 * A page for looking at riders without a ride: open /rider-studio.html on the
 * dev server and drag to look around. Not part of the build.
 *
 *   ?riders=12        a bunch, in different kits and sizes
 *   ?model=<url>      try a rigged glTF body
 *   ?webgl=1          the WebGL 2 fallback
 *
 * `window.studio.step(seconds)` rides on without waiting for frames.
 */
import {
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardNodeMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  Vector3,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createRenderSurface } from '../render/renderer';
import { createRider, KITS } from '.';

const params = new URLSearchParams(location.search);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const { renderer, backend, resize } = await createRenderSurface(canvas, params.get('webgl') === '1');

const scene = new Scene();
scene.background = new Color(0xaeb6bd);
scene.environment = new PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.5;
const sun = new DirectionalLight(0xfff1dc, 4);
sun.position.set(-3, 5, 4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.normalBias = 0.01;
for (const [side, at] of [['left', -4], ['right', 4], ['bottom', -4], ['top', 4]] as const) {
  sun.shadow.camera[side] = at;
}
const floor = new Mesh(new PlaneGeometry(60, 60), new MeshStandardNodeMaterial({ color: 0x74797e }));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(sun, floor);

const kits = Object.values(KITS);
const count = Number(params.get('riders') ?? 1);
const modelUrl = params.get('model');
const riders = Array.from({ length: count }, (_, i) => ({
  position: new Vector3((i % 4) * 1.3, 0, Math.floor(i / 4) * 2.3),
  rider: createRider({
    scene,
    kit: kits[i % kits.length]!.kit,
    body: { heightM: Number(params.get('height') ?? [1.8, 1.66, 1.92][i % 3]), build: Number(params.get('build') ?? 1) },
    seed: i,
    ...(modelUrl ? { modelUrl } : {}),
  }),
}));

await Promise.all(riders.map(({ rider }) => rider.ready));

const state = { speedMps: 9, cadenceRpm: 90, powerW: 200, gradient: 0, curvature: 0 };
const ranges: Record<keyof typeof state, [number, number, number]> = {
  speedMps: [0, 20, 0.5],
  cadenceRpm: [0, 130, 1],
  powerW: [0, 600, 10],
  gradient: [-0.15, 0.15, 0.01],
  curvature: [-0.05, 0.05, 0.005],
};
const form = document.querySelector('form')!;
for (const [name, [min, max, step]] of Object.entries(ranges)) {
  const key = name as keyof typeof state;
  const label = document.createElement('label');
  label.htmlFor = label.textContent = name;
  const input = Object.assign(document.createElement('input'), { type: 'range', id: name });
  Object.assign(input, { min, max, step });
  input.value = String(state[key]);
  const shown = document.createElement('output');
  shown.value = input.value;
  input.addEventListener('input', () => {
    state[key] = Number(input.value);
    shown.value = input.value;
  });
  form.append(label, input, shown);
}

const camera = new PerspectiveCamera(35, 1, 0.05, 200);
camera.position.set(3.4, 1.5, 1.2);
const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0.85, 0);
const fit = () => {
  const { width, height } = resize();
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
};
fit();
new ResizeObserver(fit).observe(canvas);

function step(seconds: number): void {
  const frames = Math.max(1, Math.round(seconds * 60));
  for (let i = 0; i < frames; i++) {
    for (const { rider, position } of riders) {
      const dt = seconds / frames;
      rider.update({ dt, position, heading: 0, travelled: state.speedMps * dt, ...state });
    }
  }
}

const studio = { backend, renderer, scene, camera, state, step, riders, paused: false };
Object.assign(window, { studio });
let last = performance.now();
void renderer.setAnimationLoop(() => {
  const now = performance.now();
  if (!studio.paused) step(Math.min((now - last) / 1000, 0.1));
  last = now;
  controls.update();
  renderer.render(scene, camera);
});
