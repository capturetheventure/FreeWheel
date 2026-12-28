import {
  BackSide,
  Color,
  DirectionalLight,
  Group,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicNodeMaterial,
  NodeMaterial,
  PMREMGenerator,
  QuadMesh,
  RenderTarget,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  Vector3,
  type Camera,
  type CubeRenderTarget,
  type Node,
  type Texture,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn,
  If,
  Loop,
  atan,
  asin,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  interleavedGradientNoise,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  normalize,
  output,
  positionLocal,
  positionWorld,
  screenCoordinate,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { AIR, sunDirection, sunTransmittance } from './atmosphere';
import type { Atmosphere } from './biomes/biome';
import type { Mist } from './look/air';
import type { Look, Rgb, Sunset } from './look/looks';
import { SunShadows } from './shadows';
import type { Pause } from './slices';
import type { WorldTextures } from './textures';
import type { SunPosition } from './types';

/** Sunlight above the atmosphere. Everything else, sky included, follows from it. */
const SUN_POWER = 5.4;
const MAP_WIDTH = 4096;
const MAP_HEIGHT = 1024;
const DOME_RADIUS = 10_500;
/** The map is drawn in this many parts. */
export const SKY_SLICES = 32;

type Float = Node<'float'>;
type Vec2 = Node<'vec2'>;
type Vec3 = Node<'vec3'>;

export type Sky = Awaited<ReturnType<typeof createSky>>;

/** What a surface needs that mirrors the sky. */
export interface SkyLight {
  /** See `inSkyMap`. As bright as the sky that is seen. */
  map: Texture;
  toSun: Vector3;
  /** Linear, as strong as the directional light. */
  sunlight: { color: Color; strength: number };
}

/** Where in the sky's map a direction is. Below the horizon, that is the horizon. */
export const inSkyMap = (direction: Vec3): Vec2 =>
  vec2(atan(direction.z, direction.x).div(2 * Math.PI), sqrt(asin(clamp(direction.y, 0, 1)).div(Math.PI / 2))) as unknown as Vec2;

/** Sky, sun, ambient light from the sky, and haze. */
export async function createSky(
  renderer: WebGPURenderer,
  textures: WorldTextures,
  position: SunPosition,
  atmosphere: Atmosphere,
  mist: Mist,
  { air, exposure, sunset }: Pick<Look, 'air' | 'exposure' | 'sunset'>,
  pause: Pause,
  /** Colour of what lies below the horizon past the end of the land, if that isn't haze. */
  beyond?: (ray: Vec3) => Vec3,
) {
  const toSun = sunDirection(position.elevationDeg, position.bearingDeg);
  const [r, g, b] = sunTransmittance(position.elevationDeg, atmosphere).map(
    (v, i) => v * (sunset?.sunlight[i] ?? 1),
  ) as [number, number, number];
  const strongest = Math.max(r, g, b);
  const sunColor = new Color().setRGB(r / strongest, g / strongest, b / strongest);
  const sunStrength = SUN_POWER * strongest;

  const map = await bakeSky(renderer, skyRadiance(uniform(toSun), atmosphere, sunset && { ...sunset, exposure }), pause);
  const lookUp = (direction: Vec3, level: number): Node<'vec4'> =>
    texture(map.texture, inSkyMap(direction)).level(float(level));

  const sunUniform = uniform(toSun);
  /** Colour of clouds below the summits, as `ValleyClouds` wants it. */
  const cloudColour = (ray: Vec3, light: Float, distance: Float): Vec3 => {
    const forward = dot(ray, sunUniform).mul(0.5).add(0.5).pow(6);
    const sunlit = vec3(r, g, b).mul(SUN_POWER * 0.21).mul(light.mul(0.65).add(0.35)).mul(forward.mul(0.4).add(1));
    const shade = lookUp(normalize(vec3(ray.x, 1.2, ray.z)), 5).rgb.mul(0.8);
    const kept = exp(vec3(0.7, 0.92, 1.3).mul(distance.mul(-atmosphere.haze)));
    return mix(lookUp(normalize(vec3(ray.x, 0.045, ray.z)), 5).rgb, sunlit.add(shade), kept) as unknown as Vec3;
  };

  // --- The dome that is seen, and a copy with ground below for the ambient light ---
  const geometry = new SphereGeometry(1, 48, 24);
  const direction = normalize(positionLocal);
  const material = new MeshBasicNodeMaterial({ side: BackSide, fog: false, depthWrite: false });
  material.colorNode = Fn(() => {
    const sky = lookUp(direction, 0).toVar();
    const off = float(1).sub(dot(direction, sunUniform));
    // Near the horizon it is dim enough to be seen as a disc, and looks larger than it is.
    const width = sunset ? 3.2 : 1;
    const disc = smoothstep(0.95e-5 * width, 1.35e-5 * width, off.mul(0.8)).oneMinus();
    const light = sunset ? rgb(sunset.glow).mul(6 / exposure) : vec3(r, g, b).mul(SUN_POWER * 60);
    return sky.rgb.add(light.mul(disc).mul(sky.a));
  })();
  const dome = new Mesh(geometry, material);
  dome.name = 'sky';
  dome.scale.setScalar(DOME_RADIUS);
  dome.frustumCulled = false;
  // The world is told where the camera is, not where it looks: learn it here.
  let camera: Camera | null = null;
  dome.onBeforeRender = (_renderer, _scene, seenBy) => {
    camera = seenBy;
  };
  dome.renderOrder = 10; // after everything solid, so hidden sky costs nothing

  // Ambient light and reflections come from the sky itself, without the sun's
  // disc: the directional light already is the sun. The lower half is sunlit
  // ground, which lights things from below.
  const ambientMaterial = new MeshBasicNodeMaterial({ side: BackSide, fog: false });
  const groundLight = new Color(...atmosphere.bounce)
    .multiply(new Color(r, g, b))
    .multiplyScalar((SUN_POWER * Math.max(toSun.y, 0.05) * 1.25) / Math.PI);
  ambientMaterial.colorNode = mix(
    uniform(groundLight),
    lookUp(direction, 2).rgb.mul(rgb(sunset?.fill ?? [1, 1, 1])),
    smoothstep(-0.04, 0.02, direction.y),
  );
  const ambientDome = new Mesh(geometry, ambientMaterial);
  ambientDome.scale.setScalar(100);
  const ambientScene = new Scene();
  ambientScene.add(ambientDome);
  const captureAmbient = (renderTarget: CubeRenderTarget | null) => {
    const generator = new PMREMGenerator(renderer);
    const captured = generator.fromScene(ambientScene, 0, 1, 1000, { renderTarget });
    generator.dispose();
    return captured;
  };
  const environment = captureAmbient(null);

  // --- Haze -------------------------------------------------------------------
  // Air between here and there dims things and adds its own light, blue first.
  // That light is the sky's just above the horizon in the same direction, so
  // the far hills dissolve into exactly what is behind them.
  const fogNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition).toVar();
    const distance = length(ray).toVar();
    const flat = normalize(vec3(ray.x, 0, ray.z));
    const airlight = lookUp(normalize(flat.add(vec3(0, 0.045, 0))), 5).rgb;
    const misty = mist.along(
      cameraPosition.y as unknown as Float,
      positionWorld.y as unknown as Float,
      distance as unknown as Float,
    );
    const hazy = vec3(0.7, 0.92, 1.3).mul(distance.mul(-atmosphere.haze)).sub(misty);
    const end = distance.div(EDGE).pow(16).mul(4);
    if (beyond) {
      const kept = exp(hazy);
      const seen = output.rgb.mul(kept).add(airlight.mul(kept.oneMinus()));
      const behind = mix(beyond(ray as unknown as Vec3), airlight, smoothstep(-0.001, 0.001, ray.y.div(distance)));
      return vec4(mix(behind, seen, exp(end.negate())), output.a);
    }
    const kept = exp(hazy.sub(end));
    return vec4(output.rgb.mul(kept).add(airlight.mul(kept.oneMinus())), output.a);
  })();

  // --- Sun --------------------------------------------------------------------
  const sun = new DirectionalLight(sunColor, sunStrength);
  sun.name = 'sun';
  sun.castShadow = true;
  // Clouds shade the land in patches a few hundred metres across.
  const clouds = (at: Vec3): Float => {
    const onLayer = at.xz.sub(sunUniform.xz.mul(at.y.div(sunUniform.y))) as Vec2;
    const cover = texture(textures.noise, onLayer.div(5200).add(vec2(0.37, 0.12))).level(float(1)).a;
    return smoothstep(0.66, 0.86, cover).mul(sunset?.cloudShadow ?? atmosphere.cloudShadow).oneMinus();
  };
  const shadows = new SunShadows(sun, toSun, clouds, atmosphere.hills);
  (sun.shadow as unknown as { shadowNode: Node }).shadowNode = shadows;
  const object = new Group();
  object.name = 'light';
  object.add(dome, sun, sun.target);

  const forward = new Vector3();
  return {
    object,
    /** The light from all around and the haze belong to a scene, not to an object in it. */
    enter(scene: Scene): void {
      scene.environment = environment.texture;
      scene.environmentIntensity = air.ambient ?? 1;
      scene.fogNode = fogNode;
    },
    leave(scene: Scene): void {
      if (scene.fogNode === fogNode) scene.fogNode = null;
      if (scene.environment === environment.texture) scene.environment = null;
    },
    /** The camera of the previous frame, for leaving out what it doesn't see. */
    lastCamera: () => camera,
    map: map.texture,
    toSun,
    cloudColour,
    sunlight: {
      toSun,
      color: sunColor,
      strength: sunStrength,
      reaching: (at: Vec3) => shadows.reaching(at),
      ready: () => shadows.ready(),
    },
    shadows,
    /** Call before anything that casts shadows is updated, and `shadows.draw` after it. */
    update(rider: Vector3, eye: Vector3): void {
      dome.position.copy(eye);
      forward.subVectors(rider, eye).setY(0);
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      sun.target.position.copy(rider);
      sun.position.copy(rider).addScaledVector(toSun, 100);
      shadows.aim(rider, forward);
    },
    /**
     * Swaps the computed sky for a photographed one (equirectangular, linear).
     * The world's sun has to stand where the photo's does.
     */
    async usePhoto(photo: Texture, brightness: number): Promise<void> {
      await bakeSky(renderer, photoRadiance(photo, brightness), pause, map);
      captureAmbient(environment);
    },
    dispose(): void {
      environment.dispose();
      map.dispose();
      ambientMaterial.dispose();
      geometry.dispose();
      material.dispose();
      shadows.dispose();
      sun.dispose();
    },
  };
}

/** Where the land ends, metres. However clear the air, nothing may be seen to end there. */
const EDGE = 9000;

/**
 * Computes the whole sky once, clouds included, into a texture. Per frame it
 * then costs a single lookup, which is what makes real volumetric clouds
 * affordable. Horizontal: direction around the horizon. Vertical: the square
 * root of elevation, giving the horizon the most detail. Alpha is how much of
 * the sun's disc shows through.
 */
async function bakeSky(
  renderer: WebGPURenderer,
  radiance: Node<'vec4'>,
  pause: Pause,
  target = new RenderTarget(MAP_WIDTH, MAP_HEIGHT, {
    type: HalfFloatType,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: LinearMipmapLinearFilter,
    magFilter: LinearFilter,
    wrapS: RepeatWrapping,
  }),
): Promise<RenderTarget> {
  const material = new NodeMaterial();
  material.fragmentNode = radiance;
  const quad = new QuadMesh(material);
  target.scissorTest = true;
  try {
    // In slices, each finished before the next begins: the display needs the GPU
    // as well, and one long draw can trip the watchdog of a slow one.
    for (let i = 0; i < SKY_SLICES; i++) {
      target.scissor.set((i * MAP_WIDTH) / SKY_SLICES, 0, MAP_WIDTH / SKY_SLICES, MAP_HEIGHT);
      const previous = renderer.getRenderTarget();
      const { autoClear } = renderer;
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.setRenderTarget(previous);
      renderer.autoClear = autoClear;
      await drawn(renderer);
      await pause();
    }
  } catch (error) {
    target.dispose();
    throw error;
  } finally {
    material.dispose();
  }
  return target;
}

/** Resolves when the GPU has done what it was given; with WebGL 2, after about that time. */
async function drawn(renderer: WebGPURenderer): Promise<void> {
  const { device } = renderer.backend as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } };
  await (device ? device.queue.onSubmittedWorkDone() : new Promise((resolve) => setTimeout(resolve, 20)));
}

/** An equirectangular photo, rearranged like the computed sky. */
function photoRadiance(photo: Texture, brightness: number): Node<'vec4'> {
  const { width, height } = photo.image as { width: number; height: number };
  const elevation = uv().y.mul(uv().y);
  // Four times as wide as high: only the half above the horizon.
  const row = width >= height * 4 ? elevation : elevation.mul(0.5).add(0.5);
  const at = vec2(uv().x.add(0.5), row);
  // The sun is in the picture, but its light comes from the directional light.
  const sky = texture(photo, at).level(float(0)).rgb.mul(brightness).min(SUN_POWER * 6);
  return vec4(sky, 0) as unknown as Node<'vec4'>;
}

/** Kilometres above the ground. */
const CLOUD_BASE = 1.5;
const CLOUD_TOP = 3.1;

const rgb = (colour: Rgb): Vec3 => vec3(...colour) as unknown as Vec3;

/** Of a painted sunset, how much of the computed sky stays in it. */
const COMPUTED = 0.12;

/** The clear sky of a sunset, without the light around the sun. */
function sunsetSky(direction: Vec3, facing: Float, { towards, away, zenith }: Sunset): Vec3 {
  const height = direction.y;
  // Straight away from the sun, rounding can take this below 0, which has no such power.
  const side = facing.mul(0.5).add(0.5).max(0).pow(1.6).toVar();
  const at = (i: 0 | 1 | 2 | 3) => mix(rgb(away[i]), rgb(towards[i]), side);
  // Each step begins before the last one ends: no edge to be seen in the gradient.
  const low = mix(at(0), at(1), smoothstep(0, 0.1, height));
  const middle = mix(low, at(2), smoothstep(0.03, 0.3, height));
  const high = mix(middle, at(3), smoothstep(0.14, 0.62, height));
  return mix(high, rgb(zenith), smoothstep(0.32, 0.98, height)) as unknown as Vec3;
}

/**
 * Long clouds, flat layers of them drawn out by the wind and lit from below:
 * thin ones and edges glow, thick ones stay dark. Colour, and how much they cover.
 */
function sunsetClouds(direction: Vec3, facing: Float, toSun: Vec3, { streaks }: Sunset): Node<'vec4'> {
  const plane = direction.xz.div(direction.y.add(0.09)).toVar();
  // Across the sun's direction, so that the light runs through them.
  const ahead = normalize(toSun.xz).toVar();
  const across = vec2(ahead.y.negate(), ahead.x);
  const wind = vec2(dot(plane, across.mul(0.8).add(ahead.mul(0.6))), dot(plane, ahead.mul(0.8).sub(across.mul(0.6)))).toVar();
  const layer = (scale: number, stretch: number, salt: number, detail: number) =>
    Fn(([at]: [Vec2]) => {
      const p = at.mul(vec2(scale / stretch, scale)).toVar();
      const bend = mx_fractal_noise_float(vec3(p.mul(0.55), salt + 4.3), 2, 2, 0.5).toVar();
      const drawn = p.add(vec2(bend.mul(0.5), bend.mul(0.9)));
      const broad = mx_fractal_noise_float(vec3(p.mul(vec2(0.7, 0.4)), salt), 2, 2, 0.5);
      const fine = mx_fractal_noise_float(vec3(drawn, salt + 9.1), detail, 2.15, 0.56);
      return fine.mul(0.75).add(broad.mul(0.9));
    });
  const from = 0.5 - streaks.cover * 0.72;
  const low = layer(1.15, 2.6, 2.7, 6);
  const high = layer(1.9, 4.5, 21.4, 5);
  const body = low(wind).toVar();
  // How much thinner it gets towards the sun: that side is lit.
  const lit = smoothstep(-0.16, 0.2, body.sub(low(wind.add(vec2(dot(ahead, across.mul(0.8).add(ahead.mul(0.6))), 0.8).mul(0.16))))).toVar();
  const thick = smoothstep(from, from + 0.62, body).toVar();
  const veil = smoothstep(from - 0.02, from + 0.75, high(wind)).mul(0.62).toVar();

  const near = facing.mul(0.5).add(0.5).toVar();
  const glowing = mix(
    mix(rgb(streaks.far), rgb(streaks.aside), smoothstep(0.2, 0.8, near)),
    rgb(streaks.near),
    smoothstep(0.86, 1, near).mul(smoothstep(0.12, 0.42, direction.y).oneMinus()),
  ).toVar();
  const dark = smoothstep(0.35, 0.95, thick).mul(lit.mul(0.75).oneMinus());
  const colour = mix(glowing, rgb(streaks.body), dark.mul(0.9));
  const cover = thick.mul(0.92).toVar();
  const total = cover.add(veil.mul(cover.oneMinus())).toVar();
  const both = mix(glowing.mul(0.85), colour, cover.div(max(total, 1e-3)));
  return vec4(both, total.mul(smoothstep(0.015, 0.11, direction.y))) as unknown as Node<'vec4'>;
}

function skyRadiance(toSun: Vec3, { mie: haze, eye: eyeHeight, clouds }: Atmosphere, sunset?: Sunset & { exposure: number }): Node<'vec4'> {
  const rayleighColor = vec3(...AIR.rayleigh);
  const ozoneColor = vec3(...AIR.ozone);

  const airDepth = (height: Float): Vec3 => {
    const rayleigh = exp(height.div(-AIR.rayleighHeight));
    const mie = exp(height.div(-AIR.mieHeight));
    const ozone = max(0, float(1).sub(height.sub(AIR.ozoneHeight).abs().div(AIR.ozoneWidth)));
    return rayleighColor
      .mul(rayleigh)
      .add(mie.mul(haze * (1 + AIR.mieAbsorption)))
      .add(ozoneColor.mul(ozone));
  };
  /** Distance to the top of the atmosphere. */
  const toTop = (radius: Float, up: Float): Float => {
    const top = AIR.planetRadius + AIR.top;
    return sqrt(
      max(0, float(top * top).sub(radius.mul(radius).mul(float(1).sub(up.mul(up))))),
    ).sub(radius.mul(up));
  };
  const sunlightAt = Fn(([height, up]: [Float, Float]) => {
    const radius = height.add(AIR.planetRadius);
    const steps = 8;
    const ds = toTop(radius, up).div(steps).toVar();
    const depth = vec3(0).toVar();
    Loop(steps, ({ i }) => {
      const t = float(i).add(0.5).mul(ds);
      const h = sqrt(radius.mul(radius).add(t.mul(t)).add(radius.mul(t).mul(up).mul(2))).sub(
        AIR.planetRadius,
      );
      depth.addAssign(airDepth(h).mul(ds));
    });
    return exp(depth.negate());
  });
  const henyey = (cosine: Float, g: number): Float =>
    float((1 - g * g) / (4 * Math.PI)).div(
      float(1 + g * g)
        .sub(cosine.mul(2 * g))
        .pow(1.5),
    );

  // --- Clouds: `p` in kilometres, y above the ground ---
  const cloudDensity = Fn(([p]: [Vec3]) => {
    const h = p.y.sub(CLOUD_BASE).div(CLOUD_TOP - CLOUD_BASE);
    // Broad noise decides where clouds are and how tall they grow...
    const cover = mx_fractal_noise_float(vec3(p.x.mul(0.36), 3.7, p.z.mul(0.36)), 3, 2.1, 0.5);
    const body = cover.sub(0.17 + (1 - clouds.heaped) * 0.26).sub(h.mul(0.42)).mul(smoothstep(0, 0.07, h));
    // ...and fine noise breaks up their edges, more towards the top.
    const billow = mx_fractal_noise_float(p.mul(vec3(2.3, 2.6, 2.3)), 5, 2.2, 0.52);
    return clamp(
      body.sub(0.03).add(billow.mul(mix(0.1, 0.24, h.clamp(0, 1)))).mul(5),
      0,
      1,
    );
  });

  return Fn(() => {
    const around = uv().x.mul(2 * Math.PI);
    const elevation = uv().y.mul(uv().y).mul(Math.PI / 2);
    const direction = vec3(
      cos(around).mul(cos(elevation)),
      sin(elevation),
      sin(around).mul(cos(elevation)),
    ).toVar();
    const cosine = dot(direction, toSun).toVar();

    // --- Air: single scattering, plus an even glow for light scattered again ---
    const eye = AIR.planetRadius + eyeHeight;
    const steps = 32;
    const ds = toTop(float(eye), direction.y).div(steps).toVar();
    const rayleighPhase = cosine.mul(cosine).add(1).mul(3 / (16 * Math.PI));
    const miePhase = henyey(cosine, AIR.mieForward);
    const through = vec3(1).toVar();
    const light = vec3(0).toVar();
    Loop(steps, ({ i }) => {
      const t = float(i).add(0.5).mul(ds);
      const radius = sqrt(t.mul(t).add(eye * eye).add(t.mul(direction.y).mul(2 * eye))).toVar();
      const height = radius.sub(AIR.planetRadius).toVar();
      const up = toSun.y.mul(eye).add(t.mul(cosine)).div(radius);
      const sunlight = sunlightAt(height, up);
      const rayleigh = rayleighColor.mul(exp(height.div(-AIR.rayleighHeight)));
      const mie = exp(height.div(-AIR.mieHeight)).mul(haze);
      const again = sunlight.mul(rayleigh.add(mie)).mul(0.055);
      const scattered = sunlight
        .mul(rayleigh.mul(rayleighPhase).add(mie.mul(miePhase)))
        .add(again);
      const passed = exp(airDepth(height).mul(ds).negate()).toVar();
      light.addAssign(through.mul(scattered).mul(ds));
      through.mulAssign(passed);
    });
    const sky = light.mul(SUN_POWER).toVar();
    const clear = float(1).toVar();

    if (sunset) {
      const facing = dot(normalize(direction.xz), normalize(toSun.xz)).toVar();
      const painted = sunsetSky(direction, facing as unknown as Float, sunset);
      const off = cosine.oneMinus().toVar();
      // Wide and faint, then close and bright; never so bright that its colour is lost.
      const around = exp(off.mul(-14)).mul(0.22).add(exp(off.mul(-160)).mul(0.5)).add(exp(off.mul(-2600)).mul(0.7));
      const air = painted.add(rgb(sunset.glow).mul(around)).div(sunset.exposure);
      const streaks = sunsetClouds(direction, facing as unknown as Float, toSun, sunset).toVar();
      const behind = mix(air, sky.min(1), COMPUTED);
      const lit = streaks.rgb.mul(around.mul(0.5).add(1)).div(sunset.exposure);
      return vec4(mix(behind, lit, streaks.a), streaks.a.mul(0.8).oneMinus());
    }

    // --- Veils of ice, drawn out by the wind ---
    if (clouds.veils > 0) {
      const at = direction.xz.div(direction.y.add(0.12)).mul(vec2(1.1, 3.1));
      const wisps = mx_fractal_noise_float(vec3(at.x, at.y.add(at.x.mul(0.5)), 5.1), 6, 2.1, 0.56);
      const patches = mx_fractal_noise_float(vec3(at.mul(0.45), 9.2), 2, 2, 0.5);
      const veil = smoothstep(0, 0.6, wisps.add(patches.mul(0.8))).mul(smoothstep(0.03, 0.25, direction.y)).mul(0.6 * clouds.veils);
      const ice = sunlightAt(float(8000), toSun.y).mul(SUN_POWER * 0.2).mul(cosine.max(0).pow(8).add(1));
      sky.assign(mix(sky, ice, veil));
    }

    // --- Clouds ---
    If(direction.y.greaterThan(0.028), () => {
      const near = float(CLOUD_BASE).div(direction.y).toVar();
      const far = float(CLOUD_TOP).div(direction.y);
      const stride = far.sub(near).min(9).div(clouds.steps).toVar();
      const sunlight = sunlightAt(float(2200), toSun.y).mul(SUN_POWER).toVar();
      const phase = mix(henyey(cosine, 0.65), henyey(cosine, -0.15), 0.4).toVar();
      const fromSky = vec3(0.34, 0.41, 0.52).mul(SUN_POWER * 0.085);
      const glow = vec3(0).toVar();
      const visible = float(1).toVar();
      // Starting each ray a random part of a step in turns banding into fine grain.
      const jitter = interleavedGradientNoise(screenCoordinate.xy as unknown as Vec2).toVar();
      Loop(clouds.steps, ({ i }) => {
        const p = direction.mul(near.add(float(i).add(jitter).mul(stride))).toVar();
        const density = cloudDensity(p).toVar();
        If(density.greaterThan(0.002).and(visible.greaterThan(0.01)), () => {
          const depth = float(0).toVar();
          Loop(5, ({ i: j }) => {
            const s = float(j).add(0.6);
            depth.addAssign(cloudDensity(p.add(toSun.mul(s.mul(s).mul(0.035)))).mul(s.mul(0.07)));
          });
          depth.mulAssign(22);
          // Light that was scattered several times travels further: cheap stand-in.
          const direct = exp(depth.negate())
            .mul(phase)
            .add(exp(depth.mul(-0.28)).mul(0.052))
            .add(exp(depth.mul(-0.07)).mul(0.02));
          const h = p.y.sub(CLOUD_BASE).div(CLOUD_TOP - CLOUD_BASE);
          const radiance = sunlight.mul(direct).add(fromSky.mul(h.mul(0.6).add(0.55)));
          const passed = exp(density.mul(stride).mul(-22));
          glow.addAssign(radiance.mul(visible).mul(passed.oneMinus()));
          visible.mulAssign(passed);
        });
      });
      // Far clouds fade into the haze like everything else.
      const haze = exp(near.mul(-0.05)).mul(smoothstep(0.028, 0.075, direction.y)).toVar();
      const cover = visible.oneMinus().mul(haze).toVar();
      sky.assign(sky.mul(cover.oneMinus()).add(glow.mul(haze)));
      clear.assign(cover.oneMinus());
    });
    return vec4(sky, clear);
  })() as unknown as Node<'vec4'>;
}
