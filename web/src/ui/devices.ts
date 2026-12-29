import type {
  DeviceErrorReason,
  DeviceRole,
  DiscoveredDevice,
  SensorDiscovered,
  TelemetryState,
  TrainerState,
} from '../net/protocol';
import { formatWhole } from './format';

/** The roles worth a line on screen. Speed is simulated, so nothing can fill that one. */
export const ROLES = ['trainer', 'power_meter', 'cadence', 'heart_rate'] as const;

export const ROLE_NAMES: Record<DeviceRole, string> = {
  trainer: 'Trainer',
  power_meter: 'Power meter',
  cadence: 'Cadence',
  heart_rate: 'Heart rate',
  speed: 'Speed',
};

/** What the ride gets from each job. */
export const SLOT_NAMES: Record<DeviceRole, string> = { ...ROLE_NAMES, power_meter: 'Power' };

/** What a trainer in use does anyway, so that there is nothing to choose. */
const COMES_WITH_TRAINER: readonly DeviceRole[] = ['power_meter', 'cadence'];

/** Whether a trainer doesn't bring that along. Not before it has sent something, nor if the bridge doesn't say. */
const lacks = ({ state, measures }: DiscoveredDevice, role: DeviceRole): boolean =>
  state === 'connected' && measures.length > 0 && !measures.includes(role === 'cadence' ? role : 'power');

/** The jobs to offer for a device. What it is used as always stays switchable, even if its roles were corrected since. */
export function offeredRoles(device: DiscoveredDevice, all: DiscoveredDevice[]): DeviceRole[] {
  const roles = [...new Set([...device.roles, ...device.active_roles])];
  if (!device.active_roles.includes('trainer')) return roles;
  return roles.filter(
    (role) =>
      !COMES_WITH_TRAINER.includes(role) ||
      device.active_roles.includes(role) ||
      currentHolder(all, device, role) !== null ||
      // Some send it only when they are asked as a sensor.
      lacks(device, role) ||
      device.quiet,
  );
}

/** A trainer can also be there just to measure, when something else controls it. */
export function jobName(device: DiscoveredDevice, role: DeviceRole): string {
  if (!COMES_WITH_TRAINER.includes(role) || !device.roles.includes('trainer')) return ROLE_NAMES[role];
  const name = SLOT_NAMES[role];
  return device.active_roles.includes('trainer') ? name : `${name} only`;
}

const ERROR_TITLES: Record<DeviceErrorReason, string> = {
  bluetooth_off: 'Bluetooth is off',
  bluetooth_denied: 'No permission to use Bluetooth',
  bluetooth_unavailable: 'No Bluetooth on this computer',
  not_found: 'Not found',
  unsupported: "Can't do this job",
  connection_failed: "Couldn't connect",
};

export const errorTitle = (reason: DeviceErrorReason): string => ERROR_TITLES[reason];

export type Tone = 'good' | 'busy' | 'bad' | 'none';

/** One of the jobs in a ride, and who does it. */
export interface Slot {
  role: (typeof ROLES)[number];
  device: DiscoveredDevice | null;
  /** The device's name, or what happens without one. */
  who: string;
  status: string;
  tone: Tone;
}

export function describeSlots(
  sensors: SensorDiscovered | null,
  telemetry: TelemetryState | null,
  control: TrainerState | null = null,
): Slot[] {
  const using = (role: DeviceRole) =>
    sensors?.devices.find((d) => d.active_roles.includes(role)) ?? null;
  const trainer = using('trainer');
  return ROLES.map((role): Slot => {
    const device = using(role);
    // One device with two jobs is named once.
    const same = device !== null && device === trainer && role !== 'trainer';
    if (device) {
      const reading =
        device.state !== 'connected'
          ? null
          : role === 'trainer'
            ? controlWords(control)
            : readingFor(role, telemetry);
      const who = same ? 'Measured by the trainer' : device.name;
      return { role, device, who, ...stateWords(device, reading) };
    }
    // Pedals that count their turns; the bridge prefers them to the trainer.
    const meter = using('power_meter');
    if (role === 'cadence' && meter?.state === 'connected' && meter.measures.includes(role)) {
      return {
        role,
        device: null,
        who: 'Measured by the power meter',
        status: readingFor(role, telemetry) ?? '',
        tone: 'none',
      };
    }
    // The bridge falls back to the trainer's own figures for these two.
    if (trainer && (role === 'power_meter' || role === 'cadence')) {
      if (lacks(trainer, role)) {
        return { role, device: null, who: 'Not from this trainer', status: '', tone: 'none' };
      }
      const reading = trainer.state === 'connected' ? readingFor(role, telemetry) : null;
      return {
        role,
        device: null,
        who: 'Measured by the trainer',
        status: reading ?? '',
        tone: 'none',
      };
    }
    return { role, device: null, who: 'None', status: '', tone: 'none' };
  });
}

/** The devices in a line: whether the ride can start, and the pulse or what is missing. */
export interface Glance {
  title: string;
  detail: string;
  /** Of the detail. */
  tone: Tone;
}

export function glance(sensors: SensorDiscovered | null, slots: Slot[]): Glance {
  if (nothingChosen(sensors)) {
    return { title: 'None yet', detail: 'The rider needs a trainer', tone: 'none' };
  }
  const slot = (role: Slot['role']) => slots.find((s) => s.role === role)!;
  const words = ({ role, status }: Slot) => `${ROLE_NAMES[role]}: ${status.toLowerCase()}`;
  const trainer = slot('trainer');
  const main = trainer.device ? trainer : slot('power_meter');
  const others = slots.filter((s) => s !== main && s.device);
  const trouble = others.find(({ tone }) => tone === 'bad') ?? others.find(({ tone }) => tone === 'busy');
  const heart = slot('heart_rate');
  const title = !main.device
    ? 'No trainer'
    : main.device.state === 'connected' && main.tone === 'good' && !SPECIAL.has(main.status)
      ? `${ROLE_NAMES[main.role]} connected`
      : words(main);
  if (!main.device) return { title, detail: 'Nothing measures your power yet', tone: 'bad' };
  if (trouble) return { title, detail: words(trouble), tone: trouble.tone };
  return {
    title,
    detail: heart.device ? `Heart rate ${heart.status.replace(' bpm', '')}` : 'No heart rate sensor',
    tone: main.tone === 'bad' ? 'bad' : 'none',
  };
}

function stateWords(
  device: DiscoveredDevice,
  reading: string | null,
): { status: string; tone: Tone } {
  if (device.state === 'connected') {
    if (device.error) return { status: errorTitle(device.error.reason), tone: 'bad' };
    if (device.quiet) return { status: 'Sends nothing', tone: 'bad' };
    return { status: reading ?? 'Connected', tone: 'good' };
  }
  return { status: deviceStatus(device), tone: device.state === 'failed' ? 'bad' : 'busy' };
}

/** What a trainer may be besides connected. */
const SPECIAL = new Set(['Taking control', 'Not under control', 'Only measures']);

function controlWords(trainer: TrainerState | null): string | null {
  switch (trainer?.control) {
    case 'asking':
      return 'Taking control';
    case 'blocked':
      return 'Not under control';
    case 'unsupported':
      return 'Only measures';
    default:
      return null;
  }
}

/** What a trainer that obeys can do, or why it doesn't. */
export function describeTrainer(trainer: TrainerState | null): string | null {
  if (!trainer) return null;
  if (!trainer.controllable) return trainer.problem;
  const { road, holds_power } = trainer;
  if (road === null || holds_power === null) return trainer.problem;
  const hills = {
    gradient: 'You feel the hills',
    level: 'You feel the hills roughly: it only knows levels of resistance, not gradients',
    none: "This trainer can't imitate a road, so you feel neither hills nor gears",
  }[road];
  const erg = holds_power
    ? 'ERG and workouts work.'
    : "It can't hold a power, so there is no ERG, and in a workout you hold the targets.";
  return [`${hills}. ${erg}`, trainer.problem].filter(Boolean).join(' ');
}

/** Whether hills and gears change anything. Bridges that don't say have such a trainer. */
export const feelsRoad = (trainer: TrainerState | null): boolean =>
  trainer !== null && trainer.controllable && trainer.road !== 'none';

export const holdsPower = (trainer: TrainerState | null): boolean =>
  trainer !== null && trainer.controllable && trainer.holds_power !== false;

/** Nobody has chosen a device yet, as on the first start. */
export const nothingChosen = (sensors: SensorDiscovered | null): boolean =>
  sensors !== null && sensors.devices.every((d) => d.active_roles.length === 0);

/** What to do with what was found, until something is chosen. */
export function firstChoice(sensors: SensorDiscovered | null): string | null {
  if (!sensors || sensors.devices.length === 0 || !nothingChosen(sensors)) return null;
  const trainers = sensors.devices.filter((d) => d.roles.includes('trainer')).length;
  if (trainers === 0) return 'Choose what each device should do in your ride.';
  const which =
    trainers > 1
      ? `${trainers} trainers are near. Yours most likely has the strongest signal.`
      : 'Start with your trainer.';
  return `${which} Most trainers also measure power and cadence, so you may need nothing else.`;
}

/** Live figures are the quickest proof that a sensor works. */
function readingFor(role: DeviceRole, telemetry: TelemetryState | null): string | null {
  if (!telemetry) return null;
  switch (role) {
    case 'power_meter':
      return `${formatWhole(telemetry.power_w)} W`;
    case 'cadence':
      return `${formatWhole(telemetry.cadence_rpm)} rpm`;
    case 'heart_rate':
      return telemetry.hr_bpm === null ? null : `${formatWhole(telemetry.hr_bpm)} bpm`;
    default:
      return null;
  }
}

export function deviceStatus(device: DiscoveredDevice): string {
  switch (device.state) {
    case 'available':
      return 'Not in use';
    case 'connecting':
      return 'Connecting, up to 30 s';
    case 'connected':
      return device.quiet ? 'Connected, but it sends nothing' : 'Connected';
    case 'reconnecting':
      return 'Connection lost, reconnecting';
    case 'failed':
      return device.error ? errorTitle(device.error.reason) : "Couldn't connect";
  }
}

export interface Signal {
  /** 0 to 3 bars. */
  bars: number;
  label: string;
}

export function describeSignal(rssi: number | null): Signal | null {
  if (rssi === null) return null;
  if (rssi >= -65) return { bars: 3, label: 'Strong signal' };
  if (rssi >= -80) return { bars: 2, label: 'Fair signal' };
  return { bars: 1, label: 'Weak signal' };
}

/** Who would lose `role` if `device` took it. */
export function currentHolder(
  devices: DiscoveredDevice[],
  device: DiscoveredDevice,
  role: DeviceRole,
): DiscoveredDevice | null {
  return devices.find((d) => d.id !== device.id && d.active_roles.includes(role)) ?? null;
}

/** Asked for a power beyond what it can hold. */
export const isLimited = (trainer: TrainerState | null): boolean =>
  trainer !== null && trainer.erg_applied_watts !== trainer.erg_watts;
