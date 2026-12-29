import { Scene, Timer, Vector3 } from 'three/webgpu';
import { Sound } from './audio';
import { ChaseCamera } from './camera/chaseCamera';
import { listenForGestures } from './camera/gestures';
import { Orbit } from './camera/orbit';
import { Outlook } from './camera/outlook';
import { agreeOnBridge, withoutBridge } from './net/bridgeConsent';
import { BridgeSource } from './net/bridgeSource';
import { STAND_IN_ROUTE_ID, withFreeRideWorld } from './net/freeRideWorld';
import { MockSource, type MockFailure } from './net/mockSource';
import type { RouteLoaded, TelemetryMessage } from './net/protocol';
import type { TelemetrySource } from './net/source';
import { connectWithinMs, servedByBridge, whichBridge } from './net/whichBridge';
import { Photographer } from './photos/photographer';
import { Crossfade } from './render/crossfade';
import { openCurtainWhenReady } from './render/curtain';
import { LoadingState } from './render/loading';
import { createRenderSurface } from './render/renderer';
import { Stage } from './render/stage';
import { createGhost, createRider, KITS, kitSetting } from './rider';
import { GhostRide } from './ride/ghostRide';
import { RouteTest } from './ride/routeTest';
import { RideState } from './ride/rideState';
import { lightOf } from './route/light';
import { asOneRoad } from './route/retrace';
import { emptySample, Route } from './route/route';
import './style.css';
import { askAboutBridge, browserStorage, mountUi, stillness, ViewSettings } from './ui';
import {
  createSupplies,
  createWorld,
  QualityGovernor,
  slices,
  worldSettings,
  type LookName,
  type Supplies,
  type World,
} from './world';

/** From the point between the wheels to where each of them touches the road. */
const HALF_WHEELBASE = 0.5;

/** Of the first loading, the part that is spent on what all worlds share. */
const SUPPLIES_SHARE = 0.4;

/** The world is built this far around the rider, metres. Farther jumps land where nothing is yet. */
const BUILT_AROUND = 1100;
/** What a jump beyond that gets to build the land there, milliseconds. */
const ARRIVAL_MS = 1200;

const isFreeRide = (road: RouteLoaded) => road.id === STAND_IN_ROUTE_ID;
const nameOf = (road: RouteLoaded) =>
  isFreeRide(road) ? 'a road for your free ride' : road.name;

function couldNotBuild(road: RouteLoaded, hasBefore: boolean): string {
  const what = `The 3D view of ${isFreeRide(road) ? 'your free ride' : road.name} can't be built.`;
  return hasBefore
    ? `${what} You still see the road from before, but the figures are right.`
    : `${what} You can ride without it.`;
}

/** Until the page has been shown as it is now. A hidden tab isn't, and doesn't wait. */
function painted(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve));
    setTimeout(resolve, 200);
  });
}

/** Asks the rider first if the address of this page names a stranger's bridge. */
async function createSource(params: URLSearchParams): Promise<TelemetrySource> {
  if (params.get('mock') === '1') {
    return withFreeRideWorld(
      new MockSource(params.get('fail') as MockFailure, params.get('devices') === 'many'),
    );
  }
  const store = browserStorage();
  const url = await agreeOnBridge(whichBridge(location, servedByBridge()), location, store, askAboutBridge);
  if (url === null) {
    location.replace(withoutBridge(location.href));
    return new Promise(() => {}); // the page is on its way out
  }
  return withFreeRideWorld(new BridgeSource(url, connectWithinMs(location.hostname)));
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const { renderer, backend, resize, onLost } = await createRenderSurface(
    canvas,
    params.get('webgl') === '1',
  );
  console.info(`[freewheel] rendering with ${backend}`);

  const scene = new Scene();
  const chase = new ChaseCamera();
  const ride = new RideState();
  const source = await createSource(params);
  const asked = worldSettings(params);
  const view = new ViewSettings(browserStorage(), asked);
  const loading = new LoadingState();
  openCurtainWhenReady(document.querySelector<HTMLElement>('#curtain')!, loading);
  /** Automatic quality: what this machine and display turn out to manage. */
  const governor = new QualityGovernor();
  const tier = () => (view.current.quality === 'auto' ? governor.tier : view.current.quality);
  const test = new RouteTest();
  const camera = new Orbit(view.current.framing, (framing) => {
    if (framing || view.current.framing) view.choose({ framing });
  });
  const outlook = new Outlook();
  const scenery = { test, camera, tier, outlook };
  const ui = mountUi(document.body, source, view, loading, scenery, kitSetting(params).kit);
  listenForGestures(canvas, () => (ui.state.testing ? test.camera : camera));
  if (params.get('test') === '1') ui.testRouteWhenReady();
  const sound = new Sound(view);
  ui.subscribe(() => sound.follow(ui.state));
  // Screens first. The rider is made bit by bit meanwhile.
  await painted();
  let figure = ui.state.rider;
  const rider = createRider({
    scene,
    kit: KITS[figure.kit].kit,
    body: { heightM: figure.heightCm / 100 },
  });
  // The same body, so little of it has to be made twice.
  const ghost = createGhost({ scene, body: { heightM: figure.heightCm / 100 } });
  const ghostRide = new GhostRide(ghost);
  const dress = () => {
    const before = figure;
    figure = ui.state.rider;
    const { kit, heightCm } = figure;
    if (kit !== before.kit) rider.setKit(KITS[kit].kit);
    if (heightCm !== before.heightCm) {
      void rider.setBody({ heightM: heightCm / 100 });
      void ghost.setBody({ heightM: heightCm / 100 });
    }
  };
  ui.subscribe(dress);
  const crossfade = new Crossfade(canvas, undefined, () => loading.done());
  const photographer = new Photographer(canvas, source);

  let supplies: Promise<Supplies> | null = null;
  /** Where telemetry last saw the rider, for the road that was loaded last. */
  let reported = 0;
  type Place = World & { route: Route };
  const stage = new Stage<{ key: string; road: RouteLoaded }, LookName, Place>(
    async ({ road }, look, signal) => {
      const route = asOneRoad(new Route(road));
      // They come before the first world and take almost as long.
      const before = supplies ? 0 : SUPPLIES_SHARE;
      supplies ??= createSupplies(slices(), (share) => loading.progress(before * share));
      supplies.catch(() => void (supplies = null));
      const options = { ...asked, look, renderer, scene, camera: chase.camera, supplies: await supplies };
      // So that their shaders are made with the world's.
      await Promise.all([rider.ready, ghost.ready]);
      ghost.rehearse();
      const onProgress = (share: number) => {
        // One that was given up may still get here once.
        if (!signal.aborted) loading.progress(before + (1 - before) * share);
      };
      const world = await createWorld({ ...options, route, at: reported, onProgress }, slices(signal));
      const setLook = (next: LookName) => {
        ghost.rehearse();
        return world.setLook(next, (share) => loading.progress(share));
      };
      return { ...world, setLook, route };
    },
    (_, { route }) => {
      ride.setRoute(route);
      if (lastTelemetry) ride.receive(lastTelemetry, performance.now() / 1000);
    },
  );
  let lastTelemetry: TelemetryMessage | null = null;
  /** The rider's choice, or else what suits the road that is there or on its way. */
  const wantedLook = (): LookName => {
    const { look } = view.current;
    return look === 'route' ? lightOf(stage.next?.road ?? null) : look;
  };
  /** In words, what the stage would do now. */
  const describe = () => {
    const due = stage.due(wantedLook());
    if (due === 'look') return 'Changing the light';
    return due && `Building ${nameOf(due.world.road)}`;
  };
  const bring = () => {
    const asked = describe();
    if (asked) loading.begin(asked);
    crossfade.to(async () => {
      const look = wantedLook();
      const due = stage.due(look);
      const doing = describe();
      if (doing) loading.turnTo(doing);
      try {
        await stage.bring(look);
      } catch (error) {
        console.error(error);
        if (due === 'look') loading.fail("The light can't be changed. It stays as it was.", bring);
        else if (due) {
          loading.fail(couldNotBuild(due.world.road, stage.current !== null), () => {
            stage.want(due.world);
            bring();
          });
        }
      }
    });
  };
  let shownLook = view.current.look;
  view.subscribe(() => {
    if (view.current.look === shownLook) return;
    shownLook = view.current.look;
    // It may be the same light, now for another reason.
    if (crossfade.changing || stage.due(wantedLook())) bring();
  });

  source.onMessage((message) => {
    switch (message.type) {
      case 'route.loaded':
        // The backend sends its route on every connect. After a dropped
        // connection it's normally the one we already have.
        if (stage.want({ key: JSON.stringify(message.data), road: message.data })) {
          reported = 0;
          lastTelemetry = null;
          bring();
        }
        break;
      case 'telemetry.state':
        reported = message.data.route_position_m ?? 0;
        lastTelemetry = message;
        ride.receive(message, performance.now() / 1000);
        break;
      case 'ghost.loaded':
        ghostRide.load(message.data);
        break;
    }
  });

  const fit = () => {
    const { width, height } = resize();
    chase.resize(width, height);
  };
  fit();
  new ResizeObserver(fit).observe(canvas);

  const timer = new Timer();
  timer.connect(document); // a hidden tab's pause isn't one long frame
  const road = emptySample();
  const position = new Vector3();
  const previous = new Vector3();
  /** Who moved the rider in the last frame, and how often they had been put somewhere by then. */
  let mover: RideState | RouteTest = ride;
  let relocations = ride.relocations;
  /** Where on the road the rider was drawn last, metres right of its middle. */
  let line = 0;
  /** What was drawn last: which road, and where on it. */
  let shown: { route: Route; at: number } | null = null;
  const there = emptySample();
  const isFar = (route: Route, at: number) => {
    if (shown?.route !== route) return false; // a new world is built around its rider
    const { east, north } = route.sample(shown.at, there);
    route.sample(at, there);
    return Math.hypot(there.east - east, there.north - north) > BUILT_AROUND;
  };
  /** Under the still picture: has the world built around a place before it is seen. */
  const arrive = (world: Place, at: number) => async () => {
    if (stage.current !== world) return;
    loading.begin('Building the land there');
    const { east, north, elevation } = world.route.sample(at, there);
    const riderPosition = new Vector3(east, elevation, -north);
    const pause = slices();
    const until = performance.now() + ARRIVAL_MS;
    while (performance.now() < until) {
      world.update({ dt: 0, riderPosition, cameraPosition: riderPosition });
      await pause();
    }
    shown = { route: world.route, at };
  };

  void renderer.setAnimationLoop(() => {
    timer.update();
    const dt = timer.getDelta();
    const { current } = stage;
    if (!current || crossfade.changing) {
      sound.update(null);
      governor.idle(dt);
      crossfade.afterFrame();
      return;
    }
    if (view.current.quality === 'auto') governor.frame(dt);
    const { route } = current;

    // Goes on behind a route test, which leaves the rider where the ride has them.
    ride.update(dt, performance.now() / 1000);
    const { testing } = ui.state;
    if (testing && test.road !== route) test.begin(route, ride.position);
    else if (!testing && test.road) test.end();
    if (testing) test.update(dt);
    const moving = testing ? test : ride;
    // Stays where it is until the land is there. A change of world or light comes first.
    const far = (testing || mover === test) && isFar(route, moving.position);
    if (far && !stage.due(wantedLook())) crossfade.to(arrive(current, moving.position));
    const at = far ? shown!.at : moving.position;
    shown = { route, at };
    route.sample(at, road);
    const { ridingLine } = current;
    const front = current.roadHeight(at + HALF_WHEELBASE, ridingLine);
    const rear = current.roadHeight(at - HALF_WHEELBASE, ridingLine);
    position.set(
      road.east + Math.cos(road.heading) * ridingLine,
      road.elevation + (front + rear) / 2,
      -road.north + Math.sin(road.heading) * ridingLine,
    );
    const relocated =
      !far && (moving !== mover || moving.relocations !== relocations || ridingLine !== line);
    // Riders beside the middle of the road go farther round one side of a bend.
    const rolled = relocated ? Math.abs(moving.speed) * dt : position.distanceTo(previous);
    const travelled = moving.speed < 0 ? -rolled : rolled;
    previous.copy(position);
    rider.update({
      dt,
      travelled,
      position,
      heading: road.heading,
      gradient: road.gradient + (front - rear) / (2 * HALF_WHEELBASE),
      curvature: route.curvature(at),
      speedMps: Math.abs(moving.speed),
      cadenceRpm: moving.cadence,
      powerW: moving.power,
      ftpW: ui.state.rider.ftpW,
    });
    ghostRide.update({
      dt,
      route,
      world: current,
      ride,
      rideId: testing || far ? null : (lastTelemetry?.data.ride_id ?? null),
      rider: position,
      ftpW: ui.state.rider.ftpW,
    });
    sound.update({
      speedMps: moving.speed,
      cadenceRpm: moving.cadence,
      powerW: moving.power,
      chipped: current.isChipped(at),
      shoreline: current.shoreline?.(at),
      paused: ui.state.session === 'paused',
      landscape: route.biome,
      look: stage.look ?? wantedLook(),
    });
    if (relocated) {
      mover = moving;
      relocations = moving.relocations;
      line = ridingLine;
      chase.snap();
    }
    const orbit = testing ? test.camera : camera;
    if (!testing) {
      camera.drifts = !stillness(view.current.steady);
      camera.update(dt);
    }
    const raised = outlook.update(dt);
    chase.raise(raised);
    chase.update({
      dt,
      position,
      heading: road.heading,
      gradient: road.gradient,
      placement: orbit.now(),
      groundHeight: current.groundHeight,
      freeSight: current.freeSight,
    });
    current.setTier(tier());
    const draw = (dt: number) => {
      ghostRide.shade(chase.camera.position, current.exposure());
      current.update({ dt, riderPosition: position, cameraPosition: chase.camera.position });
      current.render(chase.camera);
    };
    // The ride's pictures are taken from behind the rider, wherever the camera
    // is. Only what is drawn last in a frame is ever seen.
    const putBack = photographer.isDue && !far && (!orbit.isDefault || raised > 0) ? chase.pose() : null;
    draw(dt);
    if (!far) photographer.afterFrame(); // the picture is gone when this frame is over
    if (putBack) {
      putBack();
      draw(0);
    }
    crossfade.afterFrame();
  });

  // Without this the view stays empty, or as it was, and nobody knows why.
  onLost(() => {
    // Again and again: the mixer listens only now and then, and not in a hidden tab.
    void renderer.setAnimationLoop(() => sound.update(null));
    loading.stop(
      "The 3D view has stopped, because this computer's graphics gave up. You can ride without it.",
      () => location.reload(),
    );
  });

  source.start();

  if (import.meta.env.DEV) {
    // For poking at a running ride from the browser console.
    Object.assign(window, { freewheel: { backend, renderer, scene, chase, camera, ride, test, rider, ghost, view, source, ui, stage, governor, loading, sound } });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  const message = document.createElement('p');
  message.className = 'fatal';
  message.textContent =
    'FreeWheel could not start its 3D view. It needs a browser with WebGPU or WebGL 2.';
  document.body.append(message);
});
