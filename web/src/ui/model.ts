import { STAND_IN_ROUTE_ID } from '../net/freeRideWorld';
import type {
  AppInfo,
  BestLap,
  ClientCommand,
  DeviceRole,
  EffortsState,
  GhostsList,
  ProtocolError,
  RemoteButton,
  RemoteState,
  Ride,
  RideFile,
  RidesList,
  BiomeName,
  RouteLoaded,
  RoutesList,
  ScreenshotMoment,
  SensorDiscovered,
  ServerMessage,
  SessionState,
  SessionSummary,
  TelemetryState,
  TrainerState,
  WorkoutInfo,
  WorkoutState,
} from '../net/protocol';
import type { ConnectionStatus, TelemetrySource } from '../net/source';
import { CalmFigures } from './calm';
import { holdsPower } from './devices';
import type { KitName } from '../rider/kit';
import { ghostsFor, GhostWatch, type GhostLook } from './ghost';
import { RiderBook, type Riders } from './riders';
import {
  LIMITS,
  DEFAULTS,
  loadSettings,
  RIDER_KEY,
  saveSettings,
  type Rider,
  type Settings,
  type Store,
} from './settings';
import { ViewSettings } from './view';

/** Numbers changing faster than this can't be read. */
const REFRESH_MS = 200;
/** Telemetry sent just before the end of a ride can still arrive after its summary. */
const STRAGGLER_MS = 500;
/** The target changes with every press; the trainer gets where it ends up. */
const ERG_SETTLE_MS = 300;
/** The bridge answers every target within a few seconds, unless another window overrode it. */
const ERG_ANSWER_MS = 8000;
const SCAN_S = 45;
/** The bridge accepts more, but no road is steeper. */
const MAX_FREE_GRADIENT = 20;
const RIDES_PER_PAGE = 20;
/** What the bridge takes. Asking first saves sending a file for nothing. */
const MAX_ROUTE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_WORKOUT_FILE_BYTES = 1024 * 1024;

export const ERG_STEP_W = 5;
export const GRADIENT_STEP_PCT = 0.5;

export interface Resistance {
  mode: 'course' | 'erg';
  /** The ERG target; while following the course, the one to start from. */
  watts: number;
}

/** `leave`: whether to leave the workout. */
export type Panel =
  | 'devices'
  | 'stop'
  | 'rides'
  | 'routes'
  | 'workouts'
  | 'ghosts'
  | 'leave'
  | 'settings'
  | 'riders'
  /** What the keys do. */
  | 'keys'
  | null;
/** `now`: what is changed in the middle of a ride, picked from the others. */
export type SettingsSection = 'now' | 'riding' | 'picture' | 'camera';
/** Where on screen a message about something that went wrong belongs. */
export type NoticePlace =
  | 'start'
  | 'resistance'
  | 'devices'
  | 'scan'
  | 'rides'
  | 'routes'
  | 'workouts'
  | 'riders'
  | 'name';

export interface AppState {
  connection: ConnectionStatus;
  /** False until the first connection: "not found yet" reads differently from "lost". */
  hasConnected: boolean;
  /**
   * Latest numbers, at a readable rate and smoothed (`calm.ts`). `null` while
   * they would be old news.
   */
  telemetry: TelemetryState | null;
  /** The last known state of the ride. Outlives the connection, as the ride does. */
  session: SessionState;
  /** The pause ends by itself when the rider pedals. */
  autoPaused: boolean;
  /** `null` in a free ride, and until the bridge has sent one. */
  route: RouteLoaded | null;
  /** What there is to choose from. `null` until the bridge has sent it; an older one never does. */
  routes: RoutesList | null;
  /** A file on its way to the bridge. */
  addingRoute: boolean;
  /** The route asked for, until the bridge has confirmed or refused it. */
  choosingRoute: { id: string | null } | null;
  /** The route added last, in this window and since the panel was opened. */
  addedRoute: { id: string; alreadyThere: boolean } | null;
  /** `null` until the bridge has sent them; an older one never does. */
  workouts: WorkoutInfo[] | null;
  /** The chosen one and how far it is. `null` until the bridge has said. */
  workout: WorkoutState | null;
  /** The climbs and laps of the ride. `null` until the bridge has said; an older one never does. */
  efforts: EffortsState | null;
  /** Every rider's, on every route. The same goes for them. */
  bestLaps: BestLap[] | null;
  /** The earlier rides on the route that can ride along, every rider's. The same goes for them. */
  ghosts: GhostsList | null;
  /** How the ride compares with the one riding along. `null` without one. */
  ghost: GhostLook | null;
  /** The same three as for routes. */
  addingWorkout: boolean;
  choosingWorkout: { id: string | null } | null;
  addedWorkout: { id: string; alreadyThere: boolean } | null;
  sensors: SensorDiscovered | null;
  /**
   * The ride that just ended, or an earlier one picked from the list, until
   * dismissed or the next one starts.
   */
  summary: SessionSummary | null;
  /** The summary is of an earlier ride. */
  fromList: boolean;
  /** The saved ride behind `summary`, with its pictures. */
  ride: Ride | null;
  /** A ride ended while this window was disconnected, so its summary was missed. */
  missedEnd: boolean;
  /** Newest first. `null` until asked for. */
  rides: { list: Ride[]; hasMore: boolean } | null;
  /** The profile whose rides these are. `null`: everybody's. */
  ridesOf: string | null;
  /** The ride whose file was asked for last, until it is here; or why it won't come. */
  download: { rideId: string; problem: string | null } | null;
  /** Pictures of `ride`, as addresses an `<img>` can show. */
  pictures: Partial<Record<ScreenshotMoment, string>>;
  /** Whoever is riding, or would be. */
  rider: Rider;
  /** Whose settings those are. `null` if nobody has said, or with a bridge that has no riders. */
  riderName: string | null;
  /** Who there is to choose from. `null` with an older bridge, which knows just one. */
  riders: Riders | null;
  /** A new rider on the way to the bridge. */
  addingRider: boolean;
  /** What the trainer is doing, from the bridge. `null` until it has said. */
  trainer: TrainerState | null;
  remote: RemoteState | null;
  /** `null` unless this is the page of an app, which can be quit from here. */
  app: AppInfo | null;
  /** The app has said goodbye. Until it is opened again. */
  closed: boolean;
  /**
   * The trainer's mode and target, or what was asked for here a moment ago and
   * is still to be confirmed. A workout's targets are not in here.
   */
  resistance: Resistance;
  notices: Partial<Record<NoticePlace, string>>;
  panel: Panel;
  /** The section of the settings opened last. */
  settings: SettingsSection;
  /**
   * Looking at the route without a ride; see `ride/routeTest.ts`. Only this
   * window knows, and nothing is sent to the bridge meanwhile.
   */
  testing: boolean;
}

/**
 * Everything the screens show, and everything they can do. Knows no DOM.
 *
 * What the ride is doing always comes from the bridge, never from which button
 * was pressed here: another window may have pressed its own.
 */
export class AppModel {
  private current: AppState;
  private readonly listeners = new Set<() => void>();
  private latest: TelemetryState | null = null;
  private calm = new CalmFigures();
  private shown: TelemetryState | null = null;
  private gap: GhostLook | null = null;
  private lastRefresh = -Infinity;
  private summaryAt = -Infinity;
  /** Set until the first telemetry after connecting has been compared with what we knew. */
  private catchingUp = true;
  private ergTimer: ReturnType<typeof setTimeout> | undefined;
  private answerTimer: ReturnType<typeof setTimeout> | undefined;
  /** Asked for and not confirmed yet. */
  private asked: Resistance | null = null;
  private readonly buttonListeners = new Set<(button: RemoteButton, pressed: boolean) => void>();
  /** The ride in progress, or the last one we saw. */
  private rideId: string | null = null;
  /** A ride whose end we missed and whose summary we are looking for. */
  private wanted: string | null = null;
  /** To be tested as soon as it is there: a route of the list, or `null` for whichever is chosen. */
  private testWanted: { id: string | null } | null = null;
  private readonly book: RiderBook;
  private readonly ghost = new GhostWatch();
  private backToRides = false;
  /** The rider of this browser alone, less the kit. For a bridge without profiles. */
  private local: Settings['rider'];

  constructor(
    private readonly source: TelemetrySource,
    private readonly store: Store | null,
    private readonly now: () => number = () => performance.now(),
    private readonly saveFile: (name: string, content: Uint8Array<ArrayBuffer>) => void = () => {},
    private readonly view = new ViewSettings(store),
    /** From the page's address: comes first until another is chosen here, and isn't saved. */
    private kitFromAddress?: KitName,
  ) {
    const { rider, ergWatts } = loadSettings(store);
    this.local = rider;
    this.book = new RiderBook({
      store,
      key: source.kind === 'mock' ? `${RIDER_KEY}.mock` : RIDER_KEY,
      send: (command) => this.send(command),
      local: () => ({ ...DEFAULTS.rider, ...this.local, kit: this.view.current.kit }),
      changed: () => this.showRider(),
    });
    this.current = {
      connection: source.status,
      hasConnected: false,
      telemetry: null,
      session: 'not_started',
      autoPaused: false,
      route: null,
      routes: null,
      choosingRoute: null,
      addingRoute: false,
      addedRoute: null,
      workouts: null,
      workout: null,
      efforts: null,
      bestLaps: null,
      ghosts: null,
      ghost: null,
      addingWorkout: false,
      choosingWorkout: null,
      addedWorkout: null,
      sensors: null,
      summary: null,
      fromList: false,
      ride: null,
      missedEnd: false,
      rides: null,
      ridesOf: null,
      download: null,
      pictures: {},
      rider: this.shownRider(),
      riderName: null,
      riders: null,
      addingRider: false,
      trainer: null,
      remote: null,
      app: null,
      closed: false,
      resistance: { mode: 'course', watts: ergWatts },
      notices: {},
      panel: null,
      settings: 'riding',
      testing: false,
    };
    source.onStatus((status) => this.onStatus(status));
    source.onMessage((message) => this.onMessage(message));
  }

  get state(): AppState {
    return this.current;
  }

  get kind(): TelemetrySource['kind'] {
    return this.source.kind;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called for every press on the remote that is meant for a screen, and when one that steers is let go. */
  onButton(listener: (button: RemoteButton, pressed: boolean) => void): () => void {
    this.buttonListeners.add(listener);
    return () => this.buttonListeners.delete(listener);
  }

  // --- What the screens can do ---------------------------------------------

  /** Of whoever is riding or would be, or of another profile. */
  setRider(change: Partial<Rider>, profileId?: string): void {
    this.notice('riders', null);
    if (change.kit !== undefined) this.kitFromAddress = undefined;
    if (this.current.riders) {
      this.book.change(change, profileId);
      return;
    }
    const { kit, ...rest } = change;
    this.local = { ...this.local, ...rest };
    if (kit !== undefined) this.view.choose({ kit });
    this.save();
    this.showRider();
  }

  /** Asks who is riding first, if nobody has said. */
  startRide(): void {
    this.leaveTest();
    const { riders } = this.current;
    if (riders && riders.activeId === null) {
      this.open('riders');
      return this.notice('riders', 'Say who is riding first.');
    }
    this.book.flush();
    const { riderKg, bikeKg, ftpW } = this.current.rider;
    this.notice('resistance', null);
    this.notice('start', null);
    const sent = this.send({
      type: 'session.start',
      data: {
        rider_mass_kg: riderKg,
        bike_mass_kg: bikeKg,
        ...(this.current.workouts === null ? {} : { ftp_w: ftpW }),
        ...(riders?.activeId == null ? {} : { profile_id: riders.activeId }),
      },
    });
    if (sent) this.set({ missedEnd: false });
  }

  togglePause(): void {
    const { session } = this.current;
    if (session === 'riding') this.send({ type: 'session.pause' });
    else if (session === 'paused') this.send({ type: 'session.resume' });
  }

  /** Turns an automatic pause into one that lasts until the rider ends it. */
  stayPaused(): void {
    if (this.current.autoPaused) this.send({ type: 'session.pause' });
  }

  stopRide(save: boolean): void {
    if (!this.send({ type: 'session.stop', data: { save } })) return;
    this.set({ panel: null });
    // The bridge ends ERG with the ride. A target still on its way there would
    // only be refused.
    this.forgetAsked();
    this.showInForce();
  }

  /** Ends the program behind this page. A ride is saved, if there may be one. */
  quit(endRide: boolean): void {
    this.book.flush();
    this.send({ type: 'app.quit', data: { end_ride: endRide } });
  }

  // Riders

  /** Not during a ride: it belongs to whoever started it. */
  get canChooseRider(): boolean {
    const { session, summary, riders } = this.current;
    return session === 'not_started' && summary === null && riders !== null;
  }

  /** With a bridge that keeps no riders, it is the one of this browser. */
  get canSeeRider(): boolean {
    const { session, summary } = this.current;
    return session === 'not_started' && summary === null;
  }

  chooseRider(id: string): void {
    if (!this.canChooseRider) return;
    this.kitFromAddress = undefined;
    this.book.choose(id);
    this.open(null);
  }

  /** The panel closes, and it is their turn, once the bridge has confirmed it. */
  addRider(name: string, rider: Rider): void {
    this.notice('riders', null);
    if (this.book.add(name, rider)) this.set({ addingRider: true });
    else this.notice('riders', 'The bridge isn’t connected, so the rider was not added.');
  }

  editRider(id: string, name: string, rider: Rider): void {
    this.notice('riders', null);
    if (id === this.current.riders?.activeId) this.kitFromAddress = undefined;
    this.book.change({ name, ...rider }, id);
    this.book.flush();
  }

  removeRider(id: string): void {
    this.notice('riders', null);
    this.book.remove(id);
  }

  /** What to do with the settings from before there were riders. */
  settleLeftover(use: boolean): void {
    const { riders } = this.current;
    if (use && riders?.leftover) {
      const { riderKg, bikeKg, ftpW, heightCm, kit } = riders.leftover; // it had no ride settings
      this.setRider({ riderKg, bikeKg, ftpW, heightCm, kit });
    }
    this.book.forgetLeftover();
  }

  // Testing the route

  /** Not during a ride, nor in front of its summary, nor without a course. */
  get canTestRoute(): boolean {
    const { session, summary, route, connection } = this.current;
    const ready = session === 'not_started' && summary === null && route !== null;
    return ready && connection.state === 'connected';
  }

  testRoute(): void {
    if (this.current.testing || !this.canTestRoute) return;
    this.open(null); // while the bridge can still be told, for one to stop its scan
    this.testWanted = null;
    this.set({ testing: true });
  }

  /** Tests the route as soon as there is one, unless a ride is on. */
  testRouteWhenReady(): void {
    this.testWanted = { id: null };
  }

  /** Chooses a route of the list and tests it. */
  lookAround(id: string): void {
    if (id !== this.current.routes?.selected) this.chooseRoute(id);
    this.testWanted = { id };
    this.lookIfReady();
  }

  private lookIfReady(): void {
    const { route, choosingRoute } = this.current;
    if (this.testWanted === null || this.book.busy || choosingRoute !== null) return;
    if (this.testWanted.id !== null && this.testWanted.id !== route?.id) return;
    this.testRoute();
  }

  leaveTest(): void {
    this.testWanted = null;
    if (!this.current.testing) return;
    this.set({ testing: false, panel: null });
  }

  dismissSummary(): void {
    const { fromList } = this.current;
    this.notice('name', null);
    this.set(NO_SUMMARY);
    this.backToRides = fromList; // and to whoever's they were
    if (fromList) this.open('rides');
  }

  // Routes

  /** `null` for a free ride. The panel closes once the bridge has changed over. */
  chooseRoute(id: string | null): void {
    this.notice('routes', null);
    this.testWanted = null;
    this.set({ choosingRoute: { id } });
    const sent = this.send({ type: 'routes.select', data: { route_id: id } });
    if (!sent) this.set({ choosingRoute: null });
  }

  /** Without a `biome` the landscape is automatic. */
  async addRoute(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>, biome?: BiomeName): Promise<void> {
    this.notice('routes', null);
    if (file.size > MAX_ROUTE_FILE_BYTES) {
      return this.notice(
        'routes',
        'The file is over 10 MB. Leave heart rate and power out of the export, or split it.',
      );
    }
    this.set({ addingRoute: true, addedRoute: null });
    try {
      const content = base64(new Uint8Array(await file.arrayBuffer()));
      const data = { file_name: file.name.slice(-MAX_FILE_NAME), content, ...(biome && { biome }) };
      if (this.send({ type: 'routes.add', data })) return;
      this.notice('routes', 'The bridge isn’t connected, so the route was not added.');
    } catch {
      this.notice('routes', 'The file can’t be read. It may have been moved.');
    }
    this.set({ addingRoute: false });
  }

  removeRoute(id: string): void {
    this.notice('routes', null);
    this.send({ type: 'routes.remove', data: { route_id: id } });
  }

  /** What the land looks like along a route. `null`: automatic. */
  setLandscape(id: string, biome: BiomeName | null): void {
    this.notice('routes', null);
    this.send({ type: 'routes.set_biome', data: { route_id: id, biome } });
  }

  // Workouts

  get canChooseWorkout(): boolean {
    const { session, summary, workouts } = this.current;
    return session === 'not_started' && summary === null && workouts !== null;
  }

  /** Also while the ride is paused. */
  get inWorkout(): boolean {
    return this.current.workout?.state === 'running';
  }

  /** `null` for none. The panel closes once the bridge has confirmed it. */
  chooseWorkout(id: string | null): void {
    this.notice('workouts', null);
    // The bridge only reports changes, so nothing would confirm this.
    if (id === (this.current.workout?.workout_id ?? null)) return this.open(null);
    this.set({ choosingWorkout: { id } });
    const sent = this.send({ type: 'workouts.select', data: { workout_id: id } });
    if (!sent) this.set({ choosingWorkout: null });
  }

  async addWorkout(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<void> {
    this.notice('workouts', null);
    if (file.size > MAX_WORKOUT_FILE_BYTES) {
      return this.notice('workouts', 'The file is over 1 MB. No workout is that long.');
    }
    this.set({ addingWorkout: true, addedWorkout: null });
    try {
      const content = base64(new Uint8Array(await file.arrayBuffer()));
      const data = { file_name: file.name.slice(-MAX_FILE_NAME), content };
      if (this.send({ type: 'workouts.add', data })) return;
      this.notice('workouts', 'The bridge isn’t connected, so the workout was not added.');
    } catch {
      this.notice('workouts', 'The file can’t be read. It may have been moved.');
    }
    this.set({ addingWorkout: false });
  }

  removeWorkout(id: string): void {
    this.notice('workouts', null);
    this.send({ type: 'workouts.remove', data: { workout_id: id } });
  }

  // The ghost

  /** Only if there is a ride to choose. */
  get canChooseGhost(): boolean {
    const { session, summary, ghosts, route, riders } = this.current;
    const ready = session === 'not_started' && summary === null;
    return ready && ghostsFor(ghosts, route, riders?.activeId).length > 0;
  }

  /** `off`, `best` or a ride. */
  chooseGhost(ghost: string): void {
    this.setRider({ ghost });
    this.open(null);
  }

  skipSegment(): void {
    const segment = this.current.workout?.segment;
    if (!this.inWorkout || segment == null) return;
    this.send({ type: 'workouts.skip', data: { segment } });
  }

  leaveWorkout(): void {
    if (this.inWorkout) this.send({ type: 'workouts.leave' });
    this.open(null);
  }

  // Past rides

  /** Shows an earlier ride the way it looked when it ended. */
  viewRide(ride: Ride): void {
    if (this.current.session !== 'not_started') return;
    this.notice('name', null);
    this.forgetDownloadProblem();
    this.set({ summary: summaryOf(ride), ride, fromList: true, pictures: {}, panel: null });
  }

  /** Of the saved ride whose summary is shown. Blank for none. */
  nameRide(label: string): void {
    const { ride } = this.current;
    this.notice('name', null);
    const trimmed = label.trim();
    if (!ride || trimmed === (ride.label ?? '')) return;
    const data = { ride_id: ride.id, label: trimmed || null };
    if (this.send({ type: 'rides.set_label', data })) return;
    this.notice('name', 'The bridge isn’t connected, so the ride keeps its name.');
  }

  loadOlderRides(): void {
    this.askForRides(this.current.rides?.list.at(-1)?.id);
  }

  /** `null` for everybody's. */
  showRidesOf(profileId: string | null): void {
    this.notice('rides', null);
    this.set({ ridesOf: profileId, rides: null });
    this.askForRides();
  }

  private askForRides(before?: string): void {
    const { ridesOf } = this.current;
    this.send({
      type: 'rides.get_list',
      data: {
        limit: RIDES_PER_PAGE,
        ...(before === undefined ? {} : { before }),
        ...(ridesOf === null ? {} : { profile_id: ridesOf }),
      },
    });
  }

  loadPicture(moment: ScreenshotMoment): void {
    const { ride, pictures } = this.current;
    if (!ride || pictures[moment] !== undefined) return;
    this.send({ type: 'rides.get_screenshot', data: { ride_id: ride.id, moment } });
  }

  /** Fetches the ride's FIT file and saves it on this computer. */
  downloadRide(rideId: string): void {
    const { download } = this.current;
    // A refusal doesn't say which ride it is about, so one at a time.
    if (download !== null && download.problem === null) return;
    const sent = this.send({ type: 'rides.get_file', data: { ride_id: rideId } });
    const problem = sent ? null : 'The bridge isn’t connected, so the file can’t be fetched.';
    this.set({ download: { rideId, problem } });
  }

  open(panel: Panel): void {
    if (panel === this.current.panel) return;
    // The others are about the bridge.
    if (this.current.testing && panel !== null && panel !== 'settings' && panel !== 'keys') return;
    if (this.current.panel === 'devices') this.stopScan();
    if (panel === 'stop' && this.current.session === 'not_started') return;
    if (panel === 'routes' && !this.canChooseRoute) return;
    if (panel === 'workouts' && !this.canChooseWorkout) return;
    if (panel === 'ghosts' && !this.canChooseGhost) return;
    if (panel === 'leave' && !this.inWorkout) return;
    if (panel === 'riders' && !this.canSeeRider) return;
    this.set({ panel });
    if (panel === 'devices') {
      this.notice('devices', null);
      this.startScan();
    }
    if (panel === 'routes') {
      this.notice('routes', null);
      this.set({ addedRoute: null, choosingRoute: null });
      // The bridge looks into the folder again, where a file may have been put by hand.
      this.send({ type: 'routes.get_list' });
    }
    if (panel === 'workouts') {
      this.notice('workouts', null);
      this.set({ addedWorkout: null, choosingWorkout: null });
      this.send({ type: 'workouts.get_list' });
    }
    if (panel === 'rides') {
      this.forgetDownloadProblem();
      if (this.backToRides) this.askForRides();
      else this.showRidesOf(this.current.riders?.activeId ?? null);
      this.backToRides = false;
    }
    if (panel === 'riders') {
      this.notice('riders', null);
      this.set({ addingRider: false });
      // An older bridge knows no such message.
      if (this.current.riders) this.send({ type: 'profiles.get_list' });
    }
  }

  /** Also from one section to another. */
  openSettings(section: SettingsSection): void {
    if (!sectionsOf(this.current).includes(section)) return;
    this.set({ settings: section });
    this.open('settings');
  }

  startScan(): void {
    this.notice('scan', null);
    this.send({ type: 'control.start_scan', data: { duration_s: SCAN_S } });
  }

  stopScan(): void {
    if (this.current.sensors?.scanning) this.send({ type: 'control.stop_scan' });
  }

  connectDevice(id: string, role: DeviceRole): void {
    this.notice('devices', null);
    this.send({ type: 'control.connect_device', data: { id, role } });
  }

  disconnectDevice(id: string, role?: DeviceRole): void {
    this.notice('devices', null);
    this.send({
      type: 'control.disconnect_device',
      data: { id, ...(role === undefined ? {} : { role }) },
    });
  }

  /** Not during a ride, nor in front of its summary. */
  get canChooseRoute(): boolean {
    const { session, summary, routes } = this.current;
    return session === 'not_started' && summary === null && routes !== null;
  }

  /** Whether an ERG target has a trainer to go to. The bridge has the last word. */
  get canHoldPower(): boolean {
    const { trainer } = this.current;
    return trainer === null || holdsPower(trainer);
  }

  followCourse(): void {
    this.applyResistance({ ...this.current.resistance, mode: 'course' });
  }

  holdPower(): void {
    if (this.inWorkout) {
      const message = 'The workout sets the power. Leave the workout to do that yourself.';
      return this.notice('resistance', message);
    }
    if (!this.canHoldPower) {
      const { trainer } = this.current;
      const only = trainer?.controllable
        ? 'This trainer can’t hold a power, so there is no ERG with it.'
        : trainer?.control === 'unsupported'
          ? 'ERG needs a trainer that can be controlled. This one only measures.'
          : trainer?.problem;
      if (only) return this.notice('resistance', only);
      const connected = this.current.sensors?.devices.some(
        (d) => d.state === 'connected' && d.active_roles.includes('trainer'),
      );
      this.notice(
        'resistance',
        connected
          ? 'The trainer is connected but can’t be controlled. It may need a moment, or another app may be controlling it.'
          : 'ERG needs a smart trainer, and none is connected in the role “Trainer”.',
      );
      return;
    }
    this.applyResistance({ mode: 'erg', watts: this.limited(this.current.resistance.watts) });
  }

  toggleErg(): void {
    if (this.current.resistance.mode === 'erg') this.followCourse();
    else this.holdPower();
  }

  changeTarget(byWatts: number): void {
    const { mode, watts } = this.current.resistance;
    const next = this.limited(watts + byWatts);
    if (next === watts) return;
    this.applyResistance({ mode, watts: next }, ERG_SETTLE_MS);
  }

  /** Harder or easier: the gear on the road, the target in ERG, a workout as a whole. */
  shift(direction: 1 | -1): void {
    // Not left to the bridge in ERG, to count on from a target that is still
    // on its way there.
    if (this.current.resistance.mode === 'erg') this.changeTarget(direction * ERG_STEP_W);
    else this.send({ type: 'control.shift', data: { steps: direction } });
  }

  /** More or less of whatever the rider sets in this kind of ride. */
  adjust(direction: 1 | -1): void {
    const { resistance, route, workout } = this.current;
    const held = this.inWorkout && workout?.target_w != null;
    if (resistance.mode === 'course' && !route && !held) {
      this.changeGradient(direction * GRADIENT_STEP_PCT);
    } else this.shift(direction);
  }

  /** Free ride only: with a course, the road decides. */
  changeGradient(byPercent: number): void {
    if (!this.latest || this.current.route) return;
    const stepped = Math.round((this.latest.gradient_pct + byPercent) * 2) / 2;
    const gradient_pct = Math.min(Math.max(stepped, -MAX_FREE_GRADIENT), MAX_FREE_GRADIENT);
    if (!this.send({ type: 'control.set_resistance', data: { mode: 'sim', gradient_pct } }))
      return;
    // Don't wait for the echo: a held button counts on from here.
    this.latest = { ...this.latest, gradient_pct };
    if (this.shown) this.shown = { ...this.shown, gradient_pct };
    this.refresh();
  }

  retryConnection(): void {
    this.source.stop();
    this.source.start();
  }

  dismissNotice(place: NoticePlace): void {
    this.notice(place, null);
  }

  /** Another window of this browser changed the settings. */
  adoptSettings(): void {
    const { rider, ergWatts } = loadSettings(this.store);
    const { resistance } = this.current;
    this.local = rider;
    this.book.adopt();
    this.set({
      // In ERG the bridge says what the target is.
      resistance: resistance.mode === 'erg' ? resistance : { mode: 'course', watts: ergWatts },
    });
  }

  // --- What the bridge says --------------------------------------------------

  private onStatus(connection: ConnectionStatus): void {
    if (connection.state === 'connected') {
      this.catchingUp = true;
      this.book.onConnected();
      this.set({ connection, hasConnected: true, closed: false });
      // The scan may have ended with the connection.
      if (this.current.panel === 'devices') this.startScan();
      return;
    }
    this.forgetAsked();
    this.latest = this.shown = null;
    this.calm = new CalmFigures();
    this.book.onDisconnected();
    if (this.current.addingRoute) {
      this.notice('routes', 'The connection was lost, so the route may not have been added.');
    }
    if (this.current.addingWorkout) {
      this.notice('workouts', 'The connection was lost, so the workout may not have been added.');
    }
    if (this.current.addingRider) {
      this.notice('riders', 'The connection was lost, so the rider may not have been added.');
    }
    this.downloadFailed('The connection was lost before the file arrived. Try again.');
    this.set({
      ...{ connection, telemetry: null, efforts: null, ghost: null },
      ...{ addingRoute: false, choosingRoute: null },
      ...{ addingWorkout: false, choosingWorkout: null },
      addingRider: false,
    });
  }

  private onMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'telemetry.state':
        return this.onTelemetry(message.data);
      case 'route.loaded':
        if (message.data.id === STAND_IN_ROUTE_ID) this.leaveTest();
        return this.set({ route: message.data.id === STAND_IN_ROUTE_ID ? null : message.data });
      case 'routes.list':
        return this.onRoutes(message.data);
      case 'routes.added': {
        const { route_id, already_there } = message.data;
        const addedRoute = { id: route_id, alreadyThere: already_there };
        return this.set({ addingRoute: false, addedRoute });
      }
      case 'workouts.list':
        return this.set({ workouts: message.data.workouts });
      case 'workouts.added': {
        const { workout_id, already_there } = message.data;
        const addedWorkout = { id: workout_id, alreadyThere: already_there };
        return this.set({ addingWorkout: false, addedWorkout });
      }
      case 'workout.state':
        return this.onWorkout(message.data);
      case 'efforts.state':
        return this.set({ efforts: message.data });
      case 'records.list':
        return this.set({ bestLaps: message.data.laps });
      case 'ghosts.list':
        return this.set({ ghosts: message.data });
      case 'ghost.loaded':
        return this.ghost.load(message.data, this.current.route);
      case 'profiles.list':
        return this.book.onList(message.data.profiles);
      case 'profiles.added':
        // The first rider is made without anybody asking: the address still counts.
        if (this.current.addingRider) this.kitFromAddress = undefined;
        this.book.onAdded(message.data.profile_id);
        if (!this.current.addingRider) return;
        return this.set({
          addingRider: false,
          panel: this.current.panel === 'riders' ? null : this.current.panel,
        });
      case 'sensor.discovered':
        return this.set({ sensors: message.data });
      case 'trainer.state':
        return this.onTrainer(message.data);
      case 'remote.state':
        return this.set({ remote: message.data });
      case 'app.state':
        return this.set({ app: message.data, closed: message.data.closing });
      case 'remote.button':
        for (const listener of this.buttonListeners) listener(message.data.button, message.data.pressed);
        return;
      case 'session.summary':
        this.summaryAt = this.now();
        return this.set({
          summary: message.data,
          fromList: false,
          ride: null, // follows in `rides.updated`, if it was saved
          pictures: {},
          session: 'not_started',
          missedEnd: false,
          panel: withoutRide(this.current.panel),
        });
      case 'rides.list':
        return this.onRides(message.data);
      case 'rides.updated':
        return this.onRide(message.data);
      case 'rides.screenshot': {
        const { ride_id, moment, image } = message.data;
        if (ride_id !== this.current.ride?.id) return;
        const picture = `data:image/jpeg;base64,${image}`;
        return this.set({ pictures: { ...this.current.pictures, [moment]: picture } });
      }
      case 'rides.file':
        return this.onFile(message.data);
      case 'error':
        return this.onError(message.data);
    }
  }

  private onTrainer(trainer: TrainerState): void {
    this.set({ trainer });
    if (this.asked && isInForce(this.asked, trainer)) this.forgetAsked();
    if (!this.asked) this.showInForce();
  }

  private onRoutes(routes: RoutesList): void {
    this.set({ routes });
    const { choosingRoute } = this.current;
    if (choosingRoute === null || choosingRoute.id !== routes.selected) return;
    this.set({ choosingRoute: null });
    if (this.current.panel === 'routes') this.set({ panel: null });
  }

  private onWorkout(workout: WorkoutState): void {
    const { choosingWorkout, panel } = this.current;
    this.set({ workout });
    if (panel === 'leave' && !this.inWorkout) this.set({ panel: null });
    if (choosingWorkout === null || choosingWorkout.id !== workout.workout_id) return;
    this.set({ choosingWorkout: null });
    if (panel === 'workouts') this.set({ panel: null });
  }

  private onRides({ rides, has_more, before, profile_id }: RidesList): void {
    if (this.book.onRides(rides)) return;
    // Otherwise the rider has changed their mind about whose to see.
    if (profile_id === this.current.ridesOf) {
      const known = before === null ? [] : (this.current.rides?.list ?? []);
      const list = [...known.filter((ride) => before !== null && ride.id >= before), ...rides];
      this.set({ rides: { list, hasMore: has_more } });
    }
    if (this.wanted === null) return;
    const wanted = rides.find((ride) => ride.id === this.wanted);
    this.wanted = null;
    if (this.current.session !== 'not_started' || this.current.summary) return;
    if (wanted) this.set({ ...NO_SUMMARY, summary: summaryOf(wanted), ride: wanted });
    else this.set({ missedEnd: true });
  }

  private onRide(ride: Ride): void {
    const { rides, summary, ridesOf } = this.current;
    if (summary !== null && summary.ride_id === ride.id) {
      this.set({ ride, summary: { ...summary, label: ride.label } }); // it may have been named
    }
    if (rides === null) return;
    const known = rides.list.some((r) => r.id === ride.id);
    if (!known && ridesOf !== null && ridesOf !== ride.profile_id) return;
    const list = known
      ? rides.list.map((r) => (r.id === ride.id ? ride : r))
      : [ride, ...rides.list].sort((a, b) => (a.id < b.id ? 1 : -1));
    this.set({ rides: { ...rides, list } });
  }

  private onFile({ ride_id, file_name, content }: RideFile): void {
    if (this.current.download?.rideId !== ride_id) return;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
    } catch {
      return this.downloadFailed('The file arrived damaged. Try again.');
    }
    this.set({ download: null });
    this.saveFile(file_name, bytes);
  }

  private onTelemetry(telemetry: TelemetryState): void {
    this.latest = telemetry;
    this.shown = this.calm.next(telemetry);
    this.gap = this.ghost.look(telemetry);
    this.book.onTelemetry(telemetry.profile_id);
    const session = telemetry.session_state;
    const known = this.current.session;
    if (telemetry.ride_id !== null) this.rideId = telemetry.ride_id;
    const straggler = session !== 'not_started' && this.now() - this.summaryAt < STRAGGLER_MS;

    const { auto_paused: autoPaused } = telemetry;
    if (autoPaused !== this.current.autoPaused) this.set({ autoPaused });

    if (session !== known && !straggler) {
      if (session === 'not_started') {
        this.set({
          session,
          // With an id, the list of rides knows better; see `onRides`.
          missedEnd: this.catchingUp && this.rideId === null,
          panel: withoutRide(this.current.panel),
        });
        if (this.catchingUp && this.rideId !== null) {
          this.wanted = this.rideId;
          this.send({ type: 'rides.get_list', data: { limit: RIDES_PER_PAGE } });
        }
      } else {
        this.leaveTest(); // the ride was started from another window
        const { panel } = this.current;
        this.set({
          ...{ session, ...NO_SUMMARY, missedEnd: false },
          panel: isForSetup(panel) ? null : panel, // started from another window
        });
      }
      this.refresh();
    } else if (this.now() - this.lastRefresh >= REFRESH_MS) {
      this.refresh();
    }
    this.catchingUp = false;
    this.lookIfReady();
  }

  private onError({ code, message, ref_type }: ProtocolError): void {
    switch (ref_type) {
      case 'control.set_resistance':
      case 'control.shift':
        this.forgetAsked();
        this.showInForce();
        return this.notice('resistance', message);
      case 'control.start_scan':
        return this.notice('scan', message);
      case 'control.connect_device':
      case 'control.disconnect_device':
        return this.notice('devices', message);
      case 'profiles.get_list':
      case 'profiles.add':
      case 'profiles.change':
      case 'profiles.remove':
        if (ref_type === 'profiles.add') this.set({ addingRider: false });
        if (!this.book.onRefused(ref_type)) this.notice('riders', message);
        return;
      case 'rides.get_list':
        if (this.book.onRefused(ref_type)) return;
        return this.notice('rides', message);
      case 'rides.get_file':
        return this.downloadFailed(
          code === 'unknown_type'
            ? 'This bridge is older than this page and can’t send files. Restart it with the current version, or copy the file on its computer.'
            : message,
        );
      case 'rides.set_label':
        return this.notice(
          'name',
          code === 'unknown_type'
            ? 'This bridge is older than this page and can’t name rides. Restart it with the current version.'
            : message,
        );
      case 'routes.get_list':
      case 'routes.select':
      case 'routes.add':
      case 'routes.remove':
      case 'routes.set_biome':
        if (ref_type === 'routes.select') {
          this.testWanted = null;
          this.set({ choosingRoute: null });
        }
        if (ref_type === 'routes.add') this.set({ addingRoute: false });
        return this.notice('routes', message);
      case 'workouts.get_list':
      case 'workouts.select':
      case 'workouts.add':
      case 'workouts.remove':
        if (ref_type === 'workouts.select') this.set({ choosingWorkout: null });
        if (ref_type === 'workouts.add') this.set({ addingWorkout: false });
        return this.notice('workouts', message);
      case 'session.start':
        // `not_ready` means a ride is already on, and telemetry shows it.
        if (code !== 'not_ready') this.notice('start', message);
        return;
      // A picture that is missing leaves a gap, and one that wasn't kept is
      // no reason to disturb a ride. The console has the message.
      //
      // The other session commands are only refused when the ride isn't what we
      // thought it was. The next telemetry puts that right.
    }
  }

  // --- Inside ------------------------------------------------------------------

  private downloadFailed(problem: string): void {
    const { download } = this.current;
    if (download?.problem === null) this.set({ download: { ...download, problem } });
  }

  /** One still on its way goes on. */
  private forgetDownloadProblem(): void {
    if (this.current.download?.problem != null) this.set({ download: null });
  }

  private shownRider(): Rider {
    const { rider } = this.book;
    return this.kitFromAddress ? { ...rider, kit: this.kitFromAddress } : rider;
  }

  private showRider(): void {
    const riderName = this.book.current?.name ?? null;
    this.set({ rider: this.shownRider(), riderName, riders: this.book.state });
  }

  private showInForce(): void {
    if (this.inWorkout) return; // that target isn't the rider's
    const { trainer, resistance } = this.current;
    const watts = trainer?.erg_applied_watts ?? resistance.watts;
    const mode = trainer?.mode === 'erg' ? 'erg' : 'course';
    if (mode === resistance.mode && watts === resistance.watts) return;
    this.set({ resistance: { mode, watts } });
    this.save();
  }

  private forgetAsked(): void {
    clearTimeout(this.ergTimer);
    clearTimeout(this.answerTimer);
    this.asked = null;
  }

  /** What both this screen and the trainer allow. */
  private limited(watts: number): number {
    const { trainer } = this.current;
    const min = Math.max(LIMITS.watts.min, trainer?.erg_min_watts ?? 0);
    const max = Math.min(LIMITS.watts.max, trainer?.erg_max_watts ?? Infinity);
    return Math.max(min, Math.min(max, watts));
  }

  private applyResistance(resistance: Resistance, delayMs = 0): void {
    if (this.current.testing) return;
    this.notice('resistance', null);
    if (this.source.status.state !== 'connected') return;
    this.forgetAsked();
    this.set({ resistance });
    this.save();
    this.asked = resistance;
    if (delayMs > 0) this.ergTimer = setTimeout(() => this.sendResistance(resistance), delayMs);
    else this.sendResistance(resistance);
  }

  private sendResistance(resistance: Resistance): void {
    this.send(resistanceCommand(resistance, this.latest?.gradient_pct ?? 0));
    const { trainer } = this.current;
    // The bridge only reports changes, so nothing would confirm this.
    if (trainer && isInForce(resistance, trainer)) return this.forgetAsked();
    this.answerTimer = setTimeout(() => {
      this.forgetAsked();
      this.showInForce();
    }, ERG_ANSWER_MS);
  }

  /** The one way to the bridge. Closed while the route is being tested. */
  private send(command: ClientCommand): boolean {
    return !this.current.testing && this.source.send(command);
  }

  private refresh(): void {
    this.lastRefresh = this.now();
    this.set({ telemetry: this.shown, ghost: this.gap });
  }

  private save(): void {
    saveSettings(this.store, { rider: this.local, ergWatts: this.current.resistance.watts });
  }

  private notice(place: NoticePlace, message: string | null): void {
    if ((this.current.notices[place] ?? null) === message) return;
    const notices = { ...this.current.notices };
    if (message === null) delete notices[place];
    else notices[place] = message;
    this.set({ notices });
  }

  private set(change: Partial<AppState>): void {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }
}

/** What there is to set at this moment. A route test leaves alone what is about riding. */
export const sectionsOf = ({
  session,
  testing,
}: Pick<AppState, 'session' | 'testing'>): SettingsSection[] => [
  ...(session === 'not_started' ? [] : ['now' as const]),
  ...(testing ? [] : ['riding' as const]),
  'picture',
  'camera',
];

/** What is open once a ride has ended: not what only makes sense during one. */
const withoutRide = (panel: Panel): Panel =>
  panel === 'stop' || panel === 'leave' ? null : panel;

const isForSetup = (panel: Panel): boolean =>
  panel === 'routes' || panel === 'workouts' || panel === 'ghosts' || panel === 'riders';

function isInForce({ mode, watts }: Resistance, trainer: TrainerState): boolean {
  return mode === 'course'
    ? trainer.mode === 'sim'
    : trainer.mode === 'erg' && trainer.erg_watts === watts;
}

/** What the protocol allows, less a margin. The end has the file type. */
const MAX_FILE_NAME = 250;

function base64(bytes: Uint8Array): string {
  let text = '';
  // In pieces: they become arguments of one call, and those are limited.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

const NO_SUMMARY = { summary: null, ride: null, fromList: false, pictures: {} };

function summaryOf(ride: Ride): SessionSummary {
  return { ...ride, save_error: null, ride_id: ride.id };
}

function resistanceCommand({ mode, watts }: Resistance, gradientPct: number): ClientCommand {
  return {
    type: 'control.set_resistance',
    // With a course the gradient isn't used; in a free ride this keeps it.
    data: mode === 'erg' ? { mode, erg_watts: watts } : { mode: 'sim', gradient_pct: gradientPct },
  };
}
