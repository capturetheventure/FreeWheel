/**
 * TypeScript mirror of docs/MESSAGE_PROTOCOL.md. This is the only file that
 * knows the wire format; when the doc changes, change this file with it.
 *
 * Backend -> client messages are read leniently (unknown types and fields are
 * ignored, as the doc requires). Client -> backend messages are built field by
 * field, because the backend rejects any field it doesn't know.
 */

export const PROTOCOL_VERSION = 1;

interface Envelope<T extends string, D> {
  type: T;
  v: number;
  /** Sender's monotonic clock in ms. Not wall-clock time. */
  ts: number;
  data: D;
}

// --- Backend -> client -----------------------------------------------------

export interface TelemetryState {
  power_w: number;
  cadence_rpm: number;
  speed_mps: number;
  hr_bpm: number | null;
  distance_m: number;
  gradient_pct: number;
  timestamp_ms: number;
  /**
   * Rider's position along the loaded route; wraps on loops. `null` in a free
   * ride.
   */
  route_position_m: number | null;
  session_state: SessionState;
  /** Riding time without pauses; `null` when no ride is on. */
  session_elapsed_s: number | null;
  /** Paused because the rider stopped pedalling. Goes on by itself when they pedal. */
  auto_paused: boolean;
  /** Names the ride in progress; `null` when there is none. */
  ride_id: string | null;
  /** Whose ride it is; `null` when there is none, or nobody said. */
  profile_id: string | null;
}

/** `not_started`: the world is live, but nothing is recorded. */
export type SessionState = 'not_started' | 'riding' | 'paused';

export type SensorKind =
  | 'trainer'
  | 'power_meter'
  | 'heart_rate'
  | 'cadence'
  | 'speed'
  | 'unknown';

/** What a device can be used as. At most one device fills each role. */
export type DeviceRole = Exclude<SensorKind, 'unknown'>;

/** In every state but `available` the backend keeps trying by itself. */
export type DeviceState = 'available' | 'connecting' | 'connected' | 'reconnecting' | 'failed';

export type DeviceErrorReason =
  | 'bluetooth_off'
  | 'bluetooth_denied'
  | 'bluetooth_unavailable'
  | 'not_found'
  | 'unsupported'
  | 'connection_failed';

export interface DeviceError {
  reason: DeviceErrorReason;
  /** For the rider. */
  message: string;
}

export interface DiscoveredDevice {
  id: string;
  name: string;
  kind: SensorKind;
  rssi: number | null;
  /** Same as `state === 'connected'`. */
  connected: boolean;
  services: string[];
  state: DeviceState;
  /** Can be set while connected too: the device lacks one of its active roles. */
  error: DeviceError | null;
  /** What it can be connected as. */
  roles: DeviceRole[];
  /** What it is used as; empty for `available`. */
  active_roles: DeviceRole[];
  /** What it has been seen to measure since it was connected. */
  measures: Measured[];
  /** Connected, but it hasn't sent anything for a while. */
  quiet: boolean;
  /** Something worth knowing about it, for the rider. */
  note: string | null;
}

export type Measured = 'power' | 'cadence' | 'heart_rate';

/** A complete snapshot, not a diff. */
export interface SensorDiscovered {
  scanning: boolean;
  /** False when choices are lost once the backend stops. */
  remembered: boolean;
  devices: DiscoveredDevice[];
}

/** What the trainer is being told to do. In force, not merely asked for. */
export interface TrainerState {
  /** A trainer is connected and obeys. */
  controllable: boolean;
  mode: 'sim' | 'erg';
  /** The target asked for; `null` in `sim`. */
  erg_watts: number | null;
  /** The target after limiting it to the trainer's range; `null` in `sim`. */
  erg_applied_watts: number | null;
  /** The trainer's range, if it says. */
  erg_min_watts: number | null;
  erg_max_watts: number | null;
  /** From 1, the easiest, to `gear_count`. */
  gear: number;
  gear_count: number;
  gear_ratio: number;
  /** What the trainer says it is, while it is controllable; `null` if it doesn't say. */
  model: string | null;
  firmware: string | null;
  /** Whether it lets itself be controlled. `null` from a bridge that doesn't say. */
  control: 'none' | 'asking' | 'granted' | 'blocked' | 'unsupported' | null;
  /** How hills are felt; `null` while that is open. */
  road: 'gradient' | 'level' | 'none' | null;
  /** Whether it takes ERG targets; `null` while that is open. */
  holds_power: boolean | null;
  /** What keeps it from doing all it might be asked to, for the rider. */
  problem: string | null;
}

/** The connection to BikeControl. */
export interface RemoteState {
  state: 'off' | 'searching' | 'connected';
  name: string | null;
}

/** From a bridge that runs as an app, to the page it serves. */
export interface AppInfo {
  version: string;
  /** Where its log is, for a report. */
  log_file: string | null;
  /** What keeps this computer's Bluetooth from working, for the rider. */
  problem: string | null;
  /** The last word: it is about to end. */
  closing: boolean;
}

/** The remote's buttons that mean something on a screen. The bridge does the rest itself. */
export type RemoteButton =
  | 'up' | 'down' | 'left' | 'right' | 'select' | 'back' | 'menu'
  | 'steer_left' | 'steer_right';

/** `free`: the rider follows the road. */
export type SegmentKind = 'steady' | 'ramp' | 'free';

export interface WorkoutNote {
  /** Into the segment. */
  at_s: number;
  text: string;
}

export interface WorkoutSegment {
  kind: SegmentKind;
  duration_s: number;
  /** As a share of FTP, like `end`; `null` if free. */
  start: number | null;
  end: number | null;
  cadence_rpm: number | null;
  notes: WorkoutNote[];
  /** Which of several equal efforts this is, from 1. */
  rep: number | null;
  reps: number | null;
}

export interface WorkoutInfo {
  id: string;
  name: string;
  description: string | null;
  source: 'standard' | 'own';
  duration_s: number;
  segments: WorkoutSegment[];
}

/** The workout that is chosen or being ridden. The rest is `null` unless it is running. */
export interface WorkoutState {
  state: 'none' | 'chosen' | 'running' | 'finished' | 'left';
  workout_id: string | null;
  ftp_w: number | null;
  /** What all targets are scaled by. */
  intensity_pct: number;
  segment: number | null;
  /** `null` in a free segment too. */
  target_w: number | null;
  segment_left_s: number | null;
  workout_left_s: number | null;
  next_target_w: number | null;
}

/** What came of a workout. */
export interface WorkoutResult {
  name: string;
  ftp_w: number;
  intensity_pct: number;
  /** It got to its end, whatever was skipped on the way. */
  completed: boolean;
  /** Segments left before their end. */
  skipped: number;
  /** Share of the time on target. */
  held_pct: number | null;
  /** The segments that were ridden, with averages. */
  parts: { duration_s: number; target_w: number | null; power_w: number }[];
  /** After a test. Too low if the rider could have gone on. */
  suggested_ftp_w: number | null;
}

export type EffortKind = 'climb' | 'lap';

/** One go at a climb or a lap (at the whole route, if it isn't a loop), from end to end. */
export interface Effort {
  kind: EffortKind;
  name: string;
  /** From 1. */
  lap: number;
  /** On the route. */
  start_m: number;
  length_m: number;
  /** Riding time. */
  started_at_s: number;
  time_s: number;
  paused: boolean;
  /** Could be a record: no pause cost it that. */
  counts: boolean;
  /** The time to beat back then; `null` if there was none. */
  best_s: number | null;
  is_record: boolean;
}

export interface EffortUnderWay {
  kind: EffortKind;
  /** Which of the route's `climbs`; `null` for a lap. */
  climb: number | null;
  name: string;
  lap: number;
  started_at_s: number;
  /** Compared with the best time, in whole seconds. Below 0: ahead. `null` without one. */
  behind_s: number | null;
  paused: boolean;
}

/** The climbs and laps of the ride in progress. */
export interface EffortsState {
  under_way: EffortUnderWay[];
  /** Those that ended a moment ago. */
  finished: Effort[];
  /** One for each of the route's `climbs`. */
  climb_bests_s: (number | null)[];
  lap_best_s: number | null;
}

/** An earlier ride on the route that can ride along as a ghost. */
export interface GhostRide {
  ride_id: string;
  profile_id: string;
  started_at: string;
  duration_s: number;
  distance_m: number;
  /** Its first lap. `null`: not finished, or it doesn't count. */
  lap_s: number | null;
  best: boolean;
}

export interface GhostsList {
  route_id: string;
  rides: GhostRide[];
}

/** One value for every second of riding time, from 0 on. */
export interface GhostTrackData {
  ride_id: string;
  started_at: string;
  distance_m: number[];
  cadence_rpm: number[];
  power_w: number[];
}

export interface GhostLoaded {
  /** The ride in progress it belongs to. */
  for_ride: string;
  /** `null`: there was one, and it has been put away. */
  ghost: GhostTrackData | null;
}

/** A rider's fastest lap of a route. */
export interface BestLap {
  route_id: string;
  profile_id: string;
  time_s: number;
}

/** What came of a ride. Sent once, when it ends. */
export interface SessionSummary {
  label: string | null;
  /** Whose ride it was, and what they were called then. `null` if nobody said. */
  profile_id: string | null;
  rider_name: string | null;
  duration_s: number;
  distance_m: number;
  avg_power_w: number;
  max_power_w: number;
  avg_hr_bpm: number | null;
  avg_cadence_rpm: number | null;
  energy_kj: number;
  /** `null` in a free ride. */
  elevation_gain_m: number | null;
  /** On the bridge's machine. `null` when discarded or not saved. */
  file_path: string | null;
  /** Why saving failed. `null` when saved or discarded. */
  save_error: string | null;
  /** `null` unless saved. */
  ride_id: string | null;
  workout: WorkoutResult | null;
  /** In the order they ended. None from a bridge that doesn't time them. */
  efforts: Effort[];
}

/** What a picture shows. A ride has at most one of each. */
export type ScreenshotMoment = 'start' | 'steepest' | 'highest' | 'top_speed' | 'finish';

export interface RideScreenshot {
  moment: ScreenshotMoment;
  /** On the bridge's machine. */
  file_path: string;
}

/** A saved ride. */
export interface Ride {
  id: string;
  /** ISO 8601, in the bridge's time zone. */
  started_at: string;
  label: string | null;
  /** As in `SessionSummary`. */
  profile_id: string | null;
  rider_name: string | null;
  route_name: string | null;
  workout: WorkoutResult | null;
  duration_s: number;
  distance_m: number;
  avg_power_w: number;
  max_power_w: number;
  avg_hr_bpm: number | null;
  avg_cadence_rpm: number | null;
  energy_kj: number;
  elevation_gain_m: number | null;
  file_path: string;
  screenshots: RideScreenshot[];
  efforts: Effort[];
}

/** Newest first. */
export interface RidesList {
  rides: Ride[];
  has_more: boolean;
  /** From the request: `null` for the first page. */
  before: string | null;
  /** From the request: `null` for everybody's rides. */
  profile_id: string | null;
}

export interface Screenshot {
  ride_id: string;
  moment: ScreenshotMoment;
  /** Base64 of a JPEG. */
  image: string;
}

/** The file of a ride, exactly as it is on the bridge's machine. */
export interface RideFile {
  ride_id: string;
  /** Without a folder. */
  file_name: string;
  /** Base64 of a FIT file. */
  content: string;
}

export interface RoutePoint {
  /** Horizontal distance from the start, strictly increasing from 0. */
  distance_m: number;
  /** Metres east of the start. */
  x_m: number;
  /** Metres north of the start. */
  y_m: number;
  elevation_m: number;
}

/** What the land beside the road looks like. */
export type BiomeName = 'countryside' | 'alpine' | 'outback' | 'coast';

/** One that is worth a name and a time. */
export interface RouteClimb {
  name: string;
  start_m: number;
  /** On a loop it may reach into the next lap. */
  length_m: number;
  gain_m: number;
}

/** Sent on connect and when the route changes; never in a free ride. */
export interface RouteLoaded {
  id: string;
  name: string;
  total_distance_m: number;
  is_loop: boolean;
  /** Left out, or one we don't know: countryside. */
  biome?: BiomeName;
  /** On a loop the last point repeats the first. `Route` also accepts loops that don't. */
  points: RoutePoint[];
  /** In the order of their feet. Left out by a bridge that doesn't know them. */
  climbs?: RouteClimb[];
}

/** `standard`: comes with FreeWheel. `own`: from the rider's folder. `given`: on the command line. */
export type RouteSource = 'standard' | 'own' | 'given';

/** A route to choose from. The road itself comes with `route.loaded`. */
export interface RouteInfo {
  id: string;
  name: string;
  description: string | null;
  source: RouteSource;
  total_distance_m: number;
  is_loop: boolean;
  biome: BiomeName;
  /** The rider's choice. `null`: automatic. Left out by a bridge that offers none. */
  chosen_biome?: BiomeName | null;
  climbing_m: number;
  /** Over 100 m, uphill. */
  steepest_pct: number;
  /** Elevations at even distances from the start to the end. */
  profile: number[];
}

export interface RoutesList {
  routes: RouteInfo[];
  /** `null`: a free ride. */
  selected: string | null;
}

/**
 * What is kept for a rider. To add a setting: here, `profileData` and
 * `parseProfile`, there with a default for a bridge that doesn't know it yet, and
 * for a profile this browser remembered before there was the setting.
 */
export interface RiderSettings {
  name: string;
  rider_mass_kg: number;
  bike_mass_kg: number;
  ftp_w: number;
  height_cm: number;
  /** One of the kits of `rider/kit.ts`, or one from a newer page. `null`: none chosen. */
  kit: string | null;
  /** The ride pauses when they stop pedalling. */
  auto_pause: boolean;
  /** How much of a course's gradient the trainer simulates for them, 0 to 100. */
  trainer_difficulty_pct: number;
  /** Who rides along: `off`, `best`, or the id of a ride, which only counts on its own road. */
  ghost: string;
}

export interface RiderProfile extends RiderSettings {
  id: string;
}

export type ErrorCode = 'unknown_type' | 'validation' | 'internal' | 'not_ready';

export interface ProtocolError {
  code: ErrorCode;
  message: string;
  ref_type?: string | null;
}

export type ServerMessage =
  | Envelope<'telemetry.state', TelemetryState>
  | Envelope<'sensor.discovered', SensorDiscovered>
  | Envelope<'route.loaded', RouteLoaded>
  | Envelope<'routes.list', RoutesList>
  /** To the window that added it, after the list it is in. */
  | Envelope<'routes.added', { route_id: string; already_there: boolean }>
  | Envelope<'workouts.list', { workouts: WorkoutInfo[] }>
  /** To the window that added it, after the list it is in. */
  | Envelope<'workouts.added', { workout_id: string; already_there: boolean }>
  | Envelope<'workout.state', WorkoutState>
  | Envelope<'profiles.list', { profiles: RiderProfile[] }>
  /** To the window that added it, after the list it is in. */
  | Envelope<'profiles.added', { profile_id: string }>
  | Envelope<'efforts.state', EffortsState>
  | Envelope<'records.list', { laps: BestLap[] }>
  | Envelope<'ghosts.list', GhostsList>
  | Envelope<'ghost.loaded', GhostLoaded>
  | Envelope<'session.summary', SessionSummary>
  | Envelope<'trainer.state', TrainerState>
  | Envelope<'remote.state', RemoteState>
  /** `pressed` is false when one that steers is let go. Of the others only the press is told. */
  | Envelope<'remote.button', { button: RemoteButton; pressed: boolean }>
  | Envelope<'app.state', AppInfo>
  | Envelope<'rides.list', RidesList>
  | Envelope<'rides.updated', Ride>
  | Envelope<'rides.screenshot', Screenshot>
  | Envelope<'rides.file', RideFile>
  | Envelope<'error', ProtocolError>;

export type TelemetryMessage = Extract<ServerMessage, { type: 'telemetry.state' }>;

// --- Client -> backend -----------------------------------------------------

export type SetResistance =
  | { mode: 'sim'; gradient_pct: number }
  | { mode: 'erg'; erg_watts: number };

/** What callers pass to `TelemetrySource.send`; the envelope is added there. */
export type ClientCommand =
  | { type: 'control.set_resistance'; data: SetResistance }
  /** Harder (positive) or easier: the gear in `sim`, the target in `erg`, a workout as a whole. */
  | { type: 'control.shift'; data: { steps: number } }
  | { type: 'control.start_scan'; data?: { duration_s: number } }
  | { type: 'control.stop_scan' }
  | { type: 'control.connect_device'; data: { id: string; role: DeviceRole } }
  /** Without `role`, the device loses all of them. */
  | { type: 'control.disconnect_device'; data: { id: string; role?: DeviceRole } }
  | {
      type: 'session.start';
      /** `ftp_w` only for a bridge that knows workouts: another one refuses it. */
      data: {
        rider_mass_kg: number;
        bike_mass_kg: number;
        label?: string;
        ftp_w?: number;
        /** Only for a bridge that has sent `profiles.list`. So for `rides.get_list`. */
        profile_id?: string;
      };
    }
  | { type: 'session.pause' }
  | { type: 'session.resume' }
  | { type: 'session.stop'; data: { save: boolean } }
  | { type: 'rides.get_list'; data: { limit: number; before?: string; profile_id?: string } }
  | { type: 'rides.get_screenshot'; data: { ride_id: string; moment: ScreenshotMoment } }
  | { type: 'rides.get_file'; data: { ride_id: string } }
  /** Of a saved ride. `null`: none. An older bridge answers `unknown_type`. */
  | { type: 'rides.set_label'; data: { ride_id: string; label: string | null } }
  | { type: 'rides.add_screenshot'; data: Screenshot }
  | { type: 'routes.get_list' }
  /** `null`: a free ride. */
  | { type: 'routes.select'; data: { route_id: string | null } }
  /** `content` is base64 of a GPX file. Without a `biome` the landscape is automatic. */
  | { type: 'routes.add'; data: { file_name: string; content: string; biome?: BiomeName } }
  /** Own routes only. */
  | { type: 'routes.remove'; data: { route_id: string } }
  /** `null`: automatic. */
  | { type: 'routes.set_biome'; data: { route_id: string; biome: BiomeName | null } }
  | { type: 'workouts.get_list' }
  | { type: 'workouts.select'; data: { workout_id: string | null } }
  /** `content` is base64 of a .zwo file. */
  | { type: 'workouts.add'; data: { file_name: string; content: string } }
  /** Own workouts only. */
  | { type: 'workouts.remove'; data: { workout_id: string } }
  /** `segment` is the one to leave. */
  | { type: 'workouts.skip'; data: { segment: number } }
  | { type: 'workouts.leave' }
  | { type: 'profiles.get_list' }
  /** Without a ghost it is `best`. */
  | { type: 'profiles.add'; data: Omit<RiderSettings, 'ghost'> }
  /** What is left out stays as it is. */
  | { type: 'profiles.change'; data: Partial<RiderSettings> & { profile_id: string } }
  | { type: 'profiles.remove'; data: { profile_id: string } }
  /** Refused during a ride, unless `end_ride`. */
  | { type: 'app.quit'; data: { end_ride: boolean } }
  | { type: 'error'; data: ProtocolError };

/**
 * Serializes a command. Copies known fields one by one so that extra
 * properties on a caller's object can't reach the strict backend.
 * Throws on a non-finite number: JSON would turn it into `null`.
 */
export function encodeCommand(command: ClientCommand, ts: number): string {
  return JSON.stringify({
    type: command.type,
    v: PROTOCOL_VERSION,
    ts: Math.round(ts), // the backend models `ts` as an int
    data: commandData(command),
  });
}

function commandData(command: ClientCommand): object {
  switch (command.type) {
    case 'control.set_resistance':
      return command.data.mode === 'sim'
        ? { mode: 'sim', gradient_pct: finite(command.data.gradient_pct) }
        : { mode: 'erg', erg_watts: Math.round(finite(command.data.erg_watts)) };
    case 'control.shift':
      return { steps: Math.round(finite(command.data.steps)) };
    case 'control.start_scan':
      return command.data ? { duration_s: finite(command.data.duration_s) } : {};
    case 'control.connect_device':
      return { id: command.data.id, role: command.data.role };
    case 'control.disconnect_device': {
      const { id, role } = command.data;
      return { id, ...(role === undefined ? {} : { role }) };
    }
    case 'session.start': {
      const { rider_mass_kg, bike_mass_kg, label, ftp_w, profile_id } = command.data;
      return {
        rider_mass_kg: finite(rider_mass_kg),
        bike_mass_kg: finite(bike_mass_kg),
        ...(label === undefined ? {} : { label }),
        ...(ftp_w === undefined ? {} : { ftp_w: Math.round(finite(ftp_w)) }),
        ...(profile_id === undefined ? {} : { profile_id }),
      };
    }
    case 'control.stop_scan':
    case 'session.pause':
    case 'session.resume':
    case 'routes.get_list':
    case 'workouts.get_list':
    case 'workouts.leave':
    case 'profiles.get_list':
      return {};
    case 'profiles.add':
      return profileData(command.data);
    case 'profiles.change':
      return { profile_id: command.data.profile_id, ...profileData(command.data) };
    case 'profiles.remove':
      return { profile_id: command.data.profile_id };
    case 'session.stop':
      return { save: command.data.save };
    case 'app.quit':
      return { end_ride: command.data.end_ride };
    case 'rides.get_list': {
      const { limit, before, profile_id } = command.data;
      return {
        limit: finite(limit),
        ...(before === undefined ? {} : { before }),
        ...(profile_id === undefined ? {} : { profile_id }),
      };
    }
    case 'rides.get_screenshot':
      return { ride_id: command.data.ride_id, moment: command.data.moment };
    case 'rides.get_file':
      return { ride_id: command.data.ride_id };
    case 'rides.set_label':
      return { ride_id: command.data.ride_id, label: command.data.label };
    case 'rides.add_screenshot': {
      const { ride_id, moment, image } = command.data;
      return { ride_id, moment, image };
    }
    case 'routes.select':
    case 'routes.remove':
      return { route_id: command.data.route_id };
    case 'routes.add': {
      const { file_name, content, biome } = command.data;
      return { file_name, content, ...(biome === undefined ? {} : { biome }) };
    }
    case 'routes.set_biome':
      return { route_id: command.data.route_id, biome: command.data.biome };
    case 'workouts.select':
    case 'workouts.remove':
      return { workout_id: command.data.workout_id };
    case 'workouts.skip':
      return { segment: command.data.segment };
    case 'workouts.add':
      return { file_name: command.data.file_name, content: command.data.content };
    case 'error': {
      const { code, message, ref_type } = command.data;
      return { code, message, ...(ref_type == null ? {} : { ref_type }) };
    }
  }
}

function profileData({
  name,
  rider_mass_kg,
  bike_mass_kg,
  ftp_w,
  height_cm,
  kit,
  auto_pause,
  trainer_difficulty_pct: pct,
  ghost,
}: Partial<RiderSettings>): object {
  return {
    ...(name === undefined ? {} : { name }),
    ...(rider_mass_kg === undefined ? {} : { rider_mass_kg: finite(rider_mass_kg) }),
    ...(bike_mass_kg === undefined ? {} : { bike_mass_kg: finite(bike_mass_kg) }),
    ...(ftp_w === undefined ? {} : { ftp_w: Math.round(finite(ftp_w)) }),
    ...(height_cm === undefined ? {} : { height_cm: Math.round(finite(height_cm)) }),
    ...(kit == null ? {} : { kit }),
    ...(auto_pause === undefined ? {} : { auto_pause }),
    ...(pct === undefined ? {} : { trainer_difficulty_pct: Math.round(finite(pct)) }),
    ...(ghost === undefined ? {} : { ghost }),
  };
}

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`not a finite number: ${value}`);
  return value;
}

// --- Parsing ---------------------------------------------------------------

export type ParseResult =
  | { ok: true; message: ServerMessage }
  /** `ignored`: a type or version this client doesn't know. Not an error. */
  | { ok: false; reason: 'ignored' | 'malformed'; detail: string };

class Malformed extends Error {}

export function parseServerMessage(raw: unknown): ParseResult {
  let type = '(none)';
  try {
    if (typeof raw !== 'string') throw new Malformed('not a text frame');
    const msg = object(JSON.parse(raw), 'message');
    type = str(msg, 'type');
    const parse = PARSERS[type as ServerMessage['type']];
    if (!Object.hasOwn(PARSERS, type)) return { ok: false, reason: 'ignored', detail: type };
    // A bumped `v` means existing fields changed meaning; don't guess.
    if (msg.v !== PROTOCOL_VERSION) {
      return { ok: false, reason: 'ignored', detail: `${type} v${String(msg.v)}` };
    }
    const message = {
      type,
      v: PROTOCOL_VERSION,
      ts: num(msg, 'ts'),
      data: parse(object(msg.data, 'data')),
    } as ServerMessage;
    return { ok: true, message };
  } catch (e) {
    if (e instanceof Malformed || e instanceof SyntaxError) {
      return { ok: false, reason: 'malformed', detail: `${type}: ${e.message}` };
    }
    throw e;
  }
}

type Json = Record<string, unknown>;

const MEASURED = ['power', 'cadence', 'heart_rate'] as const;
const CONTROL_STATES = ['none', 'asking', 'granted', 'blocked', 'unsupported'] as const;
const ROAD_FEELS = ['gradient', 'level', 'none'] as const;

const PARSERS: Record<ServerMessage['type'], (d: Json) => ServerMessage['data']> = {
  'telemetry.state': (d): TelemetryState => ({
    power_w: num(d, 'power_w'),
    cadence_rpm: num(d, 'cadence_rpm'),
    speed_mps: num(d, 'speed_mps'),
    hr_bpm: optionalNum(d, 'hr_bpm'),
    distance_m: num(d, 'distance_m'),
    gradient_pct: num(d, 'gradient_pct'),
    timestamp_ms: num(d, 'timestamp_ms'),
    route_position_m: optionalNum(d, 'route_position_m'),
    session_state: oneOf(SESSION_STATES, d.session_state) ?? 'not_started',
    session_elapsed_s: optionalNum(d, 'session_elapsed_s'),
    auto_paused: d.auto_paused === true,
    ride_id: optionalStr(d, 'ride_id'),
    profile_id: optionalStr(d, 'profile_id'),
  }),
  'sensor.discovered': (d): SensorDiscovered => ({
    scanning: d.scanning === true,
    remembered: d.remembered !== false,
    devices: array(d, 'devices').map(parseDevice),
  }),
  'route.loaded': parseRoute,
  'routes.list': (d): RoutesList => ({
    routes: known(d.routes, (entry) => parseRouteInfo(object(entry, 'route'))),
    selected: optionalStr(d, 'selected'),
  }),
  'routes.added': (d) => ({
    route_id: str(d, 'route_id'),
    already_there: d.already_there === true,
  }),
  'workouts.list': (d) => ({
    workouts: known(d.workouts, (entry) => parseWorkoutInfo(object(entry, 'workout'))),
  }),
  'workouts.added': (d) => ({
    workout_id: str(d, 'workout_id'),
    already_there: d.already_there === true,
  }),
  'workout.state': (d): WorkoutState => ({
    state: oneOf(WORKOUT_STATES, d.state) ?? 'none',
    workout_id: optionalStr(d, 'workout_id'),
    ftp_w: optionalNum(d, 'ftp_w'),
    intensity_pct: num(d, 'intensity_pct'),
    segment: optionalNum(d, 'segment'),
    target_w: optionalNum(d, 'target_w'),
    segment_left_s: optionalNum(d, 'segment_left_s'),
    workout_left_s: optionalNum(d, 'workout_left_s'),
    next_target_w: optionalNum(d, 'next_target_w'),
  }),
  'efforts.state': (d): EffortsState => ({
    under_way: known(d.under_way, (entry) => {
      const e = object(entry, 'effort');
      const kind = oneOf(EFFORT_KINDS, e.kind);
      return (
        kind && {
          kind,
          climb: optionalNum(e, 'climb'),
          name: str(e, 'name'),
          lap: num(e, 'lap'),
          started_at_s: num(e, 'started_at_s'),
          behind_s: optionalNum(e, 'behind_s'),
          paused: e.paused === true,
        }
      );
    }),
    finished: parseEfforts(d.finished),
    climb_bests_s: known(d.climb_bests_s, (time) => (typeof time === 'number' ? time : null)),
    lap_best_s: optionalNum(d, 'lap_best_s'),
  }),
  'records.list': (d) => ({
    laps: known(d.laps, (entry): BestLap => {
      const lap = object(entry, 'lap');
      return {
        route_id: str(lap, 'route_id'),
        profile_id: str(lap, 'profile_id'),
        time_s: num(lap, 'time_s'),
      };
    }),
  }),
  'ghosts.list': (d): GhostsList => ({
    route_id: str(d, 'route_id'),
    rides: known(d.rides, (entry): GhostRide => {
      const ride = object(entry, 'ride');
      return {
        ride_id: str(ride, 'ride_id'),
        profile_id: str(ride, 'profile_id'),
        started_at: str(ride, 'started_at'),
        duration_s: num(ride, 'duration_s'),
        distance_m: num(ride, 'distance_m'),
        lap_s: optionalNum(ride, 'lap_s'),
        best: ride.best === true,
      };
    }),
  }),
  'ghost.loaded': (d): GhostLoaded => ({
    for_ride: str(d, 'for_ride'),
    ghost: d.ghost == null ? null : parseGhost(object(d.ghost, 'ghost')),
  }),
  'session.summary': (d): SessionSummary => ({
    label: optionalStr(d, 'label'),
    profile_id: optionalStr(d, 'profile_id'),
    rider_name: optionalStr(d, 'rider_name'),
    duration_s: num(d, 'duration_s'),
    distance_m: num(d, 'distance_m'),
    avg_power_w: num(d, 'avg_power_w'),
    max_power_w: num(d, 'max_power_w'),
    avg_hr_bpm: optionalNum(d, 'avg_hr_bpm'),
    avg_cadence_rpm: optionalNum(d, 'avg_cadence_rpm'),
    energy_kj: num(d, 'energy_kj'),
    elevation_gain_m: optionalNum(d, 'elevation_gain_m'),
    file_path: optionalStr(d, 'file_path'),
    save_error: optionalStr(d, 'save_error'),
    ride_id: optionalStr(d, 'ride_id'),
    workout: parseWorkoutResult(d.workout),
    efforts: parseEfforts(d.efforts),
  }),
  'trainer.state': (d): TrainerState => ({
    controllable: d.controllable === true,
    mode: oneOf(['sim', 'erg'], d.mode) ?? 'sim',
    erg_watts: optionalNum(d, 'erg_watts'),
    erg_applied_watts: optionalNum(d, 'erg_applied_watts'),
    erg_min_watts: optionalNum(d, 'erg_min_watts'),
    erg_max_watts: optionalNum(d, 'erg_max_watts'),
    gear: num(d, 'gear'),
    gear_count: num(d, 'gear_count'),
    gear_ratio: num(d, 'gear_ratio'),
    model: optionalStr(d, 'model'),
    firmware: optionalStr(d, 'firmware'),
    control: oneOf(CONTROL_STATES, d.control) ?? null,
    road: oneOf(ROAD_FEELS, d.road) ?? null,
    holds_power: typeof d.holds_power === 'boolean' ? d.holds_power : null,
    problem: optionalStr(d, 'problem'),
  }),
  'remote.state': (d): RemoteState => ({
    state: oneOf(['off', 'searching', 'connected'], d.state) ?? 'off',
    name: optionalStr(d, 'name'),
  }),
  'remote.button': (d) => {
    const button = oneOf(REMOTE_BUTTONS, d.button);
    if (!button) throw new Malformed(`unknown button ${String(d.button)}`);
    return { button, pressed: d.pressed !== false };
  },
  'app.state': (d): AppInfo => ({
    version: str(d, 'version'),
    log_file: optionalStr(d, 'log_file'),
    problem: d.problem == null ? null : str(object(d.problem, 'problem'), 'message'),
    closing: d.closing === true,
  }),
  'profiles.list': (d) => ({
    profiles: array(d, 'profiles').map((entry) => parseProfile(object(entry, 'profile'))),
  }),
  'profiles.added': (d) => ({ profile_id: str(d, 'profile_id') }),
  'rides.list': (d): RidesList => ({
    rides: array(d, 'rides').map((entry) => parseRide(object(entry, 'ride'))),
    has_more: d.has_more === true,
    before: optionalStr(d, 'before'),
    profile_id: optionalStr(d, 'profile_id'),
  }),
  'rides.updated': parseRide,
  'rides.screenshot': (d): Screenshot => {
    const moment = oneOf(MOMENTS, d.moment);
    if (!moment) throw new Malformed('moment is unknown');
    return { ride_id: str(d, 'ride_id'), moment, image: str(d, 'image') };
  },
  'rides.file': (d): RideFile => ({
    ride_id: str(d, 'ride_id'),
    file_name: str(d, 'file_name'),
    content: str(d, 'content'),
  }),
  error: (d): ProtocolError => ({
    code: str(d, 'code') as ErrorCode,
    message: str(d, 'message'),
    ref_type: optionalStr(d, 'ref_type'),
  }),
};

function parseDevice(entry: unknown): DiscoveredDevice {
  const d = object(entry, 'device');
  const state =
    oneOf(DEVICE_STATES, d.state) ?? (d.connected === true ? 'connected' : 'available');
  return {
    id: str(d, 'id'),
    name: str(d, 'name'),
    kind: oneOf(DEVICE_ROLES, d.kind) ?? 'unknown',
    rssi: optionalNum(d, 'rssi'),
    connected: state === 'connected',
    services: known(d.services, (s) => (typeof s === 'string' ? s : undefined)),
    state,
    error: d.error == null ? null : parseDeviceError(object(d.error, 'error')),
    roles: known(d.roles, (role) => oneOf(DEVICE_ROLES, role)),
    active_roles: known(d.active_roles, (role) => oneOf(DEVICE_ROLES, role)),
    measures: known(d.measures, (what) => oneOf(MEASURED, what)),
    quiet: d.quiet === true,
    note: optionalStr(d, 'note'),
  };
}

function parseDeviceError(d: Json): DeviceError {
  return {
    // A reason we don't know still has a message worth showing.
    reason: oneOf(ERROR_REASONS, d.reason) ?? 'connection_failed',
    message: str(d, 'message'),
  };
}

/**
 * Every profile comes into the page through here: from the bridge, from the mock,
 * and from what the browser remembered, which may be from an older page. Throws
 * if something without a default is missing.
 */
export function parseProfile(d: Json): RiderProfile {
  return {
    id: str(d, 'id'),
    name: str(d, 'name'),
    rider_mass_kg: num(d, 'rider_mass_kg'),
    bike_mass_kg: num(d, 'bike_mass_kg'),
    ftp_w: num(d, 'ftp_w'),
    height_cm: optionalNum(d, 'height_cm') ?? 180, // as in `ui/settings.ts`
    kit: optionalStr(d, 'kit'),
    auto_pause: d.auto_pause !== false,
    trainer_difficulty_pct: optionalNum(d, 'trainer_difficulty_pct') ?? 100,
    ghost: optionalStr(d, 'ghost') ?? 'best',
  };
}

function parseGhost(d: Json): GhostTrackData {
  const column = (name: 'distance_m' | 'cadence_rpm' | 'power_w') =>
    array(d, name).map((value) => {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      throw new Malformed(`${name} has something that isn't a number`);
    });
  return {
    ride_id: str(d, 'ride_id'),
    started_at: str(d, 'started_at'),
    distance_m: column('distance_m'),
    cadence_rpm: column('cadence_rpm'),
    power_w: column('power_w'),
  };
}

function parseRide(d: Json): Ride {
  return {
    id: str(d, 'id'),
    started_at: str(d, 'started_at'),
    label: optionalStr(d, 'label'),
    profile_id: optionalStr(d, 'profile_id'),
    rider_name: optionalStr(d, 'rider_name'),
    route_name: optionalStr(d, 'route_name'),
    workout: parseWorkoutResult(d.workout),
    duration_s: num(d, 'duration_s'),
    distance_m: num(d, 'distance_m'),
    avg_power_w: num(d, 'avg_power_w'),
    max_power_w: num(d, 'max_power_w'),
    avg_hr_bpm: optionalNum(d, 'avg_hr_bpm'),
    avg_cadence_rpm: optionalNum(d, 'avg_cadence_rpm'),
    energy_kj: num(d, 'energy_kj'),
    elevation_gain_m: optionalNum(d, 'elevation_gain_m'),
    file_path: str(d, 'file_path'),
    screenshots: known(d.screenshots, (entry) => {
      const shot = object(entry, 'screenshot');
      const moment = oneOf(MOMENTS, shot.moment);
      return moment && { moment, file_path: str(shot, 'file_path') };
    }),
    efforts: parseEfforts(d.efforts),
  };
}

const EFFORT_KINDS = ['climb', 'lap'] as const satisfies EffortKind[];

const parseEfforts = (value: unknown): Effort[] =>
  known(value, (entry) => {
    const e = object(entry, 'effort');
    const kind = oneOf(EFFORT_KINDS, e.kind);
    return (
      kind && {
        kind,
        name: str(e, 'name'),
        lap: num(e, 'lap'),
        start_m: num(e, 'start_m'),
        length_m: num(e, 'length_m'),
        started_at_s: num(e, 'started_at_s'),
        time_s: num(e, 'time_s'),
        paused: e.paused === true,
        counts: e.counts !== false,
        best_s: optionalNum(e, 'best_s'),
        is_record: e.is_record === true,
      }
    );
  });

/** `undefined` with a segment we can't show: leaving it out would be another workout. */
function parseWorkoutInfo(d: Json): WorkoutInfo | undefined {
  const source = oneOf(WORKOUT_SOURCES, d.source);
  const segments = array(d, 'segments').map((entry) => parseSegment(object(entry, 'segment')));
  if (!source || segments.length === 0 || segments.includes(undefined)) return undefined;
  return {
    id: str(d, 'id'),
    name: str(d, 'name'),
    description: optionalStr(d, 'description'),
    source,
    duration_s: num(d, 'duration_s'),
    segments: segments as WorkoutSegment[],
  };
}

function parseSegment(d: Json): WorkoutSegment | undefined {
  const kind = oneOf(SEGMENT_KINDS, d.kind);
  if (!kind) return undefined;
  const power = (key: string) => (kind === 'free' ? null : num(d, key));
  return {
    kind,
    duration_s: num(d, 'duration_s'),
    start: power('start'),
    end: power('end'),
    cadence_rpm: optionalNum(d, 'cadence_rpm'),
    notes: known(d.notes, (entry) => {
      const note = object(entry, 'note');
      return { at_s: num(note, 'at_s'), text: str(note, 'text') };
    }),
    rep: optionalNum(d, 'rep'),
    reps: optionalNum(d, 'reps'),
  };
}

function parseWorkoutResult(value: unknown): WorkoutResult | null {
  if (value == null) return null;
  const d = object(value, 'workout');
  return {
    name: str(d, 'name'),
    ftp_w: num(d, 'ftp_w'),
    intensity_pct: num(d, 'intensity_pct'),
    completed: d.completed === true,
    skipped: optionalNum(d, 'skipped') ?? 0,
    held_pct: optionalNum(d, 'held_pct'),
    parts: known(d.parts, (entry) => {
      const part = object(entry, 'part');
      return {
        duration_s: num(part, 'duration_s'),
        target_w: optionalNum(part, 'target_w'),
        power_w: num(part, 'power_w'),
      };
    }),
    suggested_ftp_w: optionalNum(d, 'suggested_ftp_w'),
  };
}


function parseRoute(d: Json): RouteLoaded {
  const points = array(d, 'points').map((entry): RoutePoint => {
    const p = object(entry, 'point');
    return {
      distance_m: num(p, 'distance_m'),
      x_m: num(p, 'x_m'),
      y_m: num(p, 'y_m'),
      elevation_m: num(p, 'elevation_m'),
    };
  });
  const total = num(d, 'total_distance_m');
  if (points.length < 2) throw new Malformed('a route needs at least 2 points');
  if (points[0]!.distance_m !== 0) throw new Malformed('first point must be at distance 0');
  for (let i = 1; i < points.length; i++) {
    if (points[i]!.distance_m <= points[i - 1]!.distance_m) {
      throw new Malformed(`distance_m not strictly increasing at point ${i}`);
    }
  }
  // Tolerate rounding, not a route whose points run past its own length.
  if (points.at(-1)!.distance_m > total + 1) {
    throw new Malformed('points extend beyond total_distance_m');
  }
  return {
    id: str(d, 'id'),
    name: str(d, 'name'),
    total_distance_m: total,
    is_loop: d.is_loop === true,
    biome: parseBiome(d),
    points,
    climbs: known(d.climbs, (entry): RouteClimb => {
      const climb = object(entry, 'climb');
      return {
        name: str(climb, 'name'),
        start_m: num(climb, 'start_m'),
        length_m: num(climb, 'length_m'),
        gain_m: num(climb, 'gain_m'),
      };
    }),
  };
}

/** A newer bridge may know landscapes that we don't. */
const parseBiome = (d: Json): BiomeName => oneOf(BIOMES, d.biome) ?? 'countryside';

const BIOMES = ['countryside', 'alpine', 'outback', 'coast'] as const satisfies BiomeName[];

/** `undefined` without a profile to draw or for a source we don't know. */
function parseRouteInfo(d: Json): RouteInfo | undefined {
  const source = oneOf(ROUTE_SOURCES, d.source);
  const profile = array(d, 'profile');
  if (!source || profile.length < 2) return undefined;
  return {
    id: str(d, 'id'),
    name: str(d, 'name'),
    description: optionalStr(d, 'description'),
    source,
    total_distance_m: num(d, 'total_distance_m'),
    is_loop: d.is_loop === true,
    biome: parseBiome(d),
    ...('chosen_biome' in d ? { chosen_biome: oneOf(BIOMES, d.chosen_biome) ?? null } : {}),
    climbing_m: num(d, 'climbing_m'),
    steepest_pct: num(d, 'steepest_pct'),
    profile: profile.map((elevation) => num({ elevation }, 'elevation')),
  };
}

const ROUTE_SOURCES = ['standard', 'own', 'given'] as const satisfies RouteSource[];

const WORKOUT_SOURCES = ['standard', 'own'] as const satisfies WorkoutInfo['source'][];

const SEGMENT_KINDS = ['steady', 'ramp', 'free'] as const satisfies SegmentKind[];

const WORKOUT_STATES = [
  'none',
  'chosen',
  'running',
  'finished',
  'left',
] as const satisfies WorkoutState['state'][];

const SESSION_STATES = ['not_started', 'riding', 'paused'] as const satisfies SessionState[];

const REMOTE_BUTTONS = [
  'up',
  'down',
  'left',
  'right',
  'select',
  'back',
  'menu',
  'steer_left',
  'steer_right',
] as const satisfies RemoteButton[];

const DEVICE_ROLES = [
  'trainer',
  'power_meter',
  'heart_rate',
  'cadence',
  'speed',
] as const satisfies DeviceRole[];

const DEVICE_STATES = [
  'available',
  'connecting',
  'connected',
  'reconnecting',
  'failed',
] as const satisfies DeviceState[];

const ERROR_REASONS = [
  'bluetooth_off',
  'bluetooth_denied',
  'bluetooth_unavailable',
  'not_found',
  'unsupported',
  'connection_failed',
] as const satisfies DeviceErrorReason[];

const MOMENTS = [
  'start',
  'steepest',
  'highest',
  'top_speed',
  'finish',
] as const satisfies ScreenshotMoment[];

function oneOf<T extends string>(options: readonly T[], value: unknown): T | undefined {
  return options.find((option) => option === value);
}

/** The entries of a list that `read` recognises; a missing list is empty. */
function known<T>(value: unknown, read: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  return value.map(read).filter((entry) => entry !== undefined);
}

function object(value: unknown, what: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Malformed(`${what} is not an object`);
  }
  return value as Json;
}

function array(o: Json, key: string): unknown[] {
  const value = o[key];
  if (!Array.isArray(value)) throw new Malformed(`${key} is not an array`);
  return value;
}

function str(o: Json, key: string): string {
  const value = o[key];
  if (typeof value !== 'string') throw new Malformed(`${key} is not a string`);
  return value;
}

function num(o: Json, key: string): number {
  const value = o[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Malformed(`${key} is not a number`);
  }
  return value;
}

function optionalNum(o: Json, key: string): number | null {
  return o[key] == null ? null : num(o, key);
}

function optionalStr(o: Json, key: string): string | null {
  return o[key] == null ? null : str(o, key);
}
