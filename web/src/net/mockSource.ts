import { MockDevices } from './mockDevices';
import { MockEfforts } from './mockEfforts';
import { MockGhosts } from './mockGhosts';
import { MockRide } from './mockRide';
import { MockTrainer } from './mockTrainer';
import { MockProfiles } from './mockProfiles';
import { MockRides } from './mockRides';
import { MockRoutes } from './mockRoutes';
import { MockWorkouts } from './mockWorkouts';
import {
  PROTOCOL_VERSION,
  type ClientCommand,
  type ErrorCode,
  type RiderProfile,
  type ServerMessage,
} from './protocol';
import { SourceEvents, type TelemetrySource } from './source';

const PERIOD_MS = 50; // 20 Hz, like the bridge
const MAX_STEP_S = 0.05;
const DEFAULT_SCAN_S = 30;

/** With `fail: 'connection'`: how long it holds, and how long it is gone. */
const DROP_AFTER_MS = 20_000;
const DROPPED_MS = 12_000;

/** What goes wrong, to see the screens for it. `?mock=1&fail=saving` */
export type MockFailure = 'bluetooth' | 'connection' | 'saving' | 'download' | null;

/** `?mock=1`: a backend in the browser that speaks the same messages. */
export class MockSource implements TelemetrySource {
  readonly kind = 'mock';
  private readonly events = new SourceEvents();
  private readonly ride = new MockRide(null);
  private readonly devices: MockDevices;
  private readonly trainer = new MockTrainer();
  private readonly rides: MockRides;
  private readonly efforts = new MockEfforts((message) => this.emit(message));
  private readonly ghosts = new MockGhosts((message) => this.emit(message));
  private readonly routes = new MockRoutes(
    (message) => this.emit(message),
    (route) => {
      this.ride.changeRoute(route);
      this.efforts.changeRoute(route);
      this.ghosts.changeRoute(route);
      this.rides.routeName = route?.name ?? null;
    },
  );
  private readonly workouts = new MockWorkouts((message) => this.emit(message));
  private readonly profiles = new MockProfiles((message) => this.emit(message));
  private rider: RiderProfile | null = null;
  private loading: Promise<void> | undefined;
  private label: string | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private linkTimer: ReturnType<typeof setTimeout> | undefined;
  private lastTick = 0;

  constructor(
    private readonly fail: MockFailure = null,
    manyDevices = false,
  ) {
    this.devices = new MockDevices(fail === 'bluetooth', manyDevices);
    this.rides = new MockRides(
      'FreeWheel Demo Loop',
      (message) => this.emit(message),
      fail === 'download',
      undefined,
      (id) => this.profiles.find(id),
    );
  }

  readonly onMessage = this.events.onMessage.bind(this.events);
  readonly onStatus = this.events.onStatus.bind(this.events);

  get status() {
    return this.events.status;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.lastTick = performance.now();
    this.timer = setInterval(() => this.tick(), PERIOD_MS);
    this.events.setStatus({ state: 'connecting' });
    const { timer } = this;
    this.loading ??= this.routes.load();
    void this.loading.then(() => {
      if (this.timer === timer) this.connect();
    });
  }

  stop(): void {
    clearInterval(this.timer);
    clearTimeout(this.linkTimer);
    this.timer = undefined;
    this.events.setStatus({ state: 'idle' });
  }

  send(command: ClientCommand): boolean {
    if (this.status.state !== 'connected') return false;
    // The bridge's answers never arrive before `send` has returned.
    queueMicrotask(() => this.handle(command));
    return true;
  }

  private connect(): void {
    this.events.setStatus({ state: 'connected' });
    const route = this.routes.selected;
    if (route) this.emit({ type: 'route.loaded', data: route });
    this.emit({ type: 'routes.list', data: this.routes.list() });
    this.workouts.publishAll();
    this.profiles.publish();
    this.efforts.publishAll();
    this.ghosts.publish();
    this.emit({ type: 'sensor.discovered', data: this.devices.snapshot() });
    this.emit({
      type: 'trainer.state',
      data: this.trainer.snapshot(this.obeys),
    });
    this.emit({ type: 'remote.state', data: { state: 'off', name: null } });
    if (this.fail === 'connection') {
      this.linkTimer = setTimeout(() => this.drop(), DROP_AFTER_MS);
    }
  }

  /** Whether there is a trainer, and it does what it is told. */
  private get obeys(): boolean {
    return this.devices.trainer?.control === 'granted';
  }

  /** The ride goes on without us, as it does on the bridge. */
  private drop(): void {
    this.events.setStatus({ state: 'disconnected', retryAt: performance.now() + DROPPED_MS });
    this.linkTimer = setTimeout(() => this.connect(), DROPPED_MS);
  }

  private handle(command: ClientCommand): void {
    const refuse = (message: string | null, code: ErrorCode = 'not_ready') => {
      if (message !== null) {
        this.emit({ type: 'error', data: { code, message, ref_type: command.type } });
      }
    };
    const { ride, devices, trainer, workouts } = this;
    if (this.rides.handle(command, refuse)) return;
    if (this.profiles.handle(command, this.rider?.id ?? null, refuse)) return;
    if (this.routes.handle(command, ride.state !== 'not_started', refuse)) return;
    if (workouts.handle(command, ride.state !== 'not_started', refuse)) return;
    switch (command.type) {
      case 'control.start_scan':
        return refuse(devices.startScan(command.data?.duration_s ?? DEFAULT_SCAN_S));
      case 'control.stop_scan':
        return devices.stopScan();
      case 'control.connect_device':
        return refuse(devices.connect(command.data.id, command.data.role));
      case 'control.disconnect_device':
        return refuse(devices.disconnect(command.data.id, command.data.role));
      case 'control.set_resistance':
        if (command.data.mode === 'sim') {
          trainer.followRoad();
          // With a course, the gradient comes from the road.
          ride.freeGradientPct = command.data.gradient_pct;
        } else if (workouts.running) {
          refuse('The workout sets the power. Leave the workout to do that yourself.');
        } else if (!this.obeys) refuse('No controllable trainer is connected.');
        else if (!devices.trainer?.holds_power) refuse("This trainer can't hold a power.");
        else trainer.hold(command.data.erg_watts);
        return;
      case 'control.shift':
        if (workouts.shift(command.data.steps)) return;
        if (!trainer.shift(command.data.steps, this.obeys)) {
          refuse('No controllable trainer is connected.');
        }
        return;
      case 'session.start': {
        if (ride.state !== 'not_started') return refuse('A ride is already on. Stop it first.');
        const { profile_id } = command.data;
        const rider = this.profiles.find(profile_id) ?? null;
        if (profile_id !== undefined && !rider) {
          return refuse("This rider isn't there any more. Choose another one.", 'validation');
        }
        if (workouts.start(command.data.ftp_w) !== null) {
          return refuse('The workout needs your FTP.', 'validation');
        }
        this.label = command.data.label ?? null;
        this.rider = rider;
        this.rides.start();
        this.trainer.startRide();
        this.efforts.start(rider?.id ?? null);
        ride.start(command.data.rider_mass_kg + command.data.bike_mass_kg);
        return this.ghosts.start(this.rides.current!, rider);
      }
      case 'session.pause':
      case 'session.resume':
        if (ride.state === 'not_started') return refuse('There is no ride.');
        ride.state = command.type === 'session.pause' ? 'paused' : 'riding';
        return;
      case 'session.stop':
        if (ride.state === 'not_started') return refuse('There is no ride.');
        return this.finish(command.data.save);
      case 'error':
        return;
    }
  }

  private finish(save: boolean): void {
    const failed = save && this.fail === 'saving';
    const figures = this.ride.stop();
    const workout = this.workouts.finish();
    const efforts = this.efforts.finish(save);
    const { rider } = this;
    this.rider = null;
    this.trainer.followRoad();
    const saved = save && !failed;
    this.ghosts.finish(saved, efforts);
    const ride_id = this.rides.finish(figures, this.label, saved, workout, rider, efforts);
    this.emit({
      type: 'session.summary',
      data: {
        ...figures,
        ...{ ride_id, workout, efforts },
        label: this.label,
        profile_id: rider?.id ?? null,
        rider_name: rider?.name ?? null,
        file_path: save && !failed ? '(mock: no file was written)' : null,
        save_error: failed
          ? 'No space left on device. The recording is kept; the bridge tries again when it next starts.'
          : null,
      },
    });
  }

  private tick(): void {
    const now = performance.now();
    // Browsers slow timers down in background tabs; ride the time that really
    // passed, in steps small enough to stay stable.
    let elapsed = Math.min((now - this.lastTick) / 1000, 5);
    this.lastTick = now;
    while (elapsed > 0) {
      const step = Math.min(elapsed, MAX_STEP_S);
      this.devices.step(step);
      this.trainer.step(step);
      this.ride.step(step);
      this.efforts.step(step, this.ride.telemetry(0));
      this.ghosts.step(this.ride.telemetry(0));
      if (this.ride.state === 'riding') {
        this.workouts.step(step, this.ride.telemetry(0).power_w);
      }
      elapsed -= step;
    }
    const { devices, ride } = this;
    const { trainer: abilities } = devices;
    const { obeys } = this;
    this.trainer.abilities = abilities;
    this.trainer.workoutWatts = abilities?.holds_power ? this.workouts.target : null;
    ride.ergWatts = obeys ? this.trainer.target : null;
    ride.gearFactor = obeys && abilities?.road !== 'none' ? this.trainer.gearFactor : 1;
    ride.sensors.power = devices.measures('power');
    ride.sensors.cadence = devices.measures('cadence');
    ride.sensors.heartRate = devices.isConnected('heart_rate');

    const change = devices.takeChange();
    if (change) this.emit({ type: 'sensor.discovered', data: change });
    this.workouts.publishChange();
    this.efforts.publishChange();
    const order = this.trainer.takeChange(obeys);
    if (order) this.emit({ type: 'trainer.state', data: order });
    this.emit({
      type: 'telemetry.state',
      data: {
        ...ride.telemetry(Math.round(now)),
        ride_id: this.rides.current,
        profile_id: this.rider?.id ?? null,
      },
    });
  }

  private emit(message: Pick<ServerMessage, 'type' | 'data'>): void {
    if (this.status.state !== 'connected') return;
    this.events.emit({
      ...message,
      v: PROTOCOL_VERSION,
      ts: Math.round(performance.now()),
    } as ServerMessage);
  }
}
