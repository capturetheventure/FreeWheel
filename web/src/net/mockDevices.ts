import type {
  DeviceError,
  DeviceRole,
  DeviceState,
  DiscoveredDevice,
  Measured,
  SensorDiscovered,
  TrainerState,
} from './protocol';

/** What a trainer lets the bridge do with it. */
export type Abilities = Pick<TrainerState, 'control' | 'road' | 'holds_power' | 'problem'>;

interface Spec {
  id: string;
  name: string;
  roles: [DeviceRole, ...DeviceRole[]];
  services: string[];
  rssi: number;
  /** Seconds into a scan until it is found. */
  foundAfter: number;
  /** How many attempts to connect fail before one works. */
  failures: number;
  measures: Measured[];
  /** For trainers. */
  abilities?: Abilities;
  note?: string;
}

const FULL: Abilities = {
  control: 'granted',
  road: 'gradient',
  holds_power: true,
  problem: null,
};

const SPECS: Spec[] = [
  {
    id: 'mock-trainer',
    name: 'Mock Trainer',
    roles: ['trainer', 'power_meter', 'cadence'],
    services: ['ftms', 'cycling_power', 'cycling_speed_cadence'],
    rssi: -52,
    foundAfter: 0.8,
    failures: 0,
    measures: ['power', 'cadence'],
    abilities: FULL,
  },
  {
    id: 'mock-hr',
    name: 'Mock HR Strap',
    roles: ['heart_rate'],
    services: ['heart_rate'],
    rssi: -67,
    foundAfter: 1.9,
    failures: 0,
    measures: ['heart_rate'],
  },
  {
    id: 'mock-cadence',
    name: 'Mock Cadence Pod',
    roles: ['cadence'],
    services: ['cycling_speed_cadence'],
    rssi: -84,
    foundAfter: 3.6,
    failures: 1,
    measures: ['cadence'],
  },
  {
    id: 'mock-pedals',
    name: 'Mock Power Pedals',
    roles: ['power_meter'],
    services: ['cycling_power'],
    rssi: -73,
    foundAfter: 5.2,
    failures: 0,
    measures: ['power', 'cadence'],
  },
];

/** With `?mock=1&devices=many`: nothing chosen, and trainers of all kinds around. */
const MORE_SPECS: Spec[] = [
  {
    id: 'mock-trainer-2',
    name: 'Mock ERG Trainer',
    roles: ['trainer'],
    services: ['ftms'],
    rssi: -78,
    foundAfter: 1.2,
    failures: 0,
    measures: ['power', 'cadence'],
    abilities: { ...FULL, road: 'none' },
  },
  {
    id: 'mock-levels',
    name: 'Mock Level Trainer',
    roles: ['trainer'],
    services: ['ftms'],
    rssi: -61,
    foundAfter: 1.6,
    failures: 0,
    measures: ['power'],
    abilities: { ...FULL, road: 'level', holds_power: false },
  },
  {
    id: 'mock-classic',
    name: 'Mock Classic',
    roles: ['trainer'],
    services: ['ftms'],
    rssi: -70,
    foundAfter: 2.4,
    failures: 0,
    measures: ['power', 'cadence'],
    abilities: {
      control: 'unsupported',
      road: null,
      holds_power: null,
      problem:
        "This trainer only measures: it can't be controlled over the standard Bluetooth service " +
        "for trainers. Your ride works all the same, but hills aren't felt. Use the trainer's " +
        'own gears or resistance.',
    },
  },
  {
    id: 'mock-taken',
    name: 'Mock Taken Trainer',
    roles: ['trainer', 'power_meter'],
    services: ['cycling_power', 'ftms'],
    rssi: -83,
    foundAfter: 2.9,
    failures: 0,
    measures: ['power', 'cadence'],
    abilities: {
      control: 'blocked',
      road: null,
      holds_power: null,
      problem:
        "The trainer doesn't let FreeWheel control it; most likely another app does. Close all " +
        'others that use it, also on your phone. It still measures. ' +
        '(It answered: control not permitted.)',
    },
  },
  {
    id: 'mock-old-smart',
    name: 'Mock Old Smart',
    roles: ['power_meter'],
    services: ['cycling_power'],
    rssi: -75,
    foundAfter: 3.3,
    failures: 0,
    measures: ['power'],
    note:
      'This is a smart trainer that can only be controlled with a protocol of its maker, which ' +
      "FreeWheel doesn't speak. It measures, but hills and ERG don't reach it. New firmware may " +
      'add the standard one (FTMS).',
  },
];

const CONNECT_S = 1.6;
const GIVE_UP_S = 3.5;
const RETRY_S = 9;
const RSSI_PERIOD_S = 2;

const NOT_FOUND: DeviceError = {
  reason: 'not_found',
  message:
    "The device doesn't answer. Wake it up (pedal, or put the strap on) and bring it closer. " +
    'Many devices connect to one app at a time, so close all others that use it, also on your phone.',
};

interface Device {
  spec: Spec;
  state: DeviceState;
  error: DeviceError | null;
  activeRoles: DeviceRole[];
  failures: number;
  /** Seconds until the next thing happens to it, while connecting or failed. */
  wait: number;
}

/**
 * Pretend Bluetooth: devices turn up during a scan, connecting takes a moment,
 * and one of them needs a second try. Requests return why they were turned
 * down, or null. Time passes only in `step`.
 */
export class MockDevices {
  private readonly devices: Device[] = [];
  private scanLeft = 0;
  private scanned = 0;
  private time = 0;
  private changed = true;

  private readonly specs: Spec[];

  constructor(
    private readonly bluetoothOff = false,
    /** As on a first start, in a room full of them. */
    many = false,
  ) {
    this.specs = many ? [...SPECS, ...MORE_SPECS] : SPECS;
    if (bluetoothOff || many) return;
    // One is already in use, so there is a ride to look at without pairing.
    const trainer = this.add(SPECS[0]!);
    trainer.state = 'connected';
    trainer.activeRoles = ['trainer'];
  }

  step(dt: number): void {
    const before = this.time;
    this.time += dt;
    for (const device of this.devices) {
      if (device.state !== 'connecting' && device.state !== 'failed') continue;
      device.wait -= dt;
      if (device.wait <= 0) this.advance(device);
    }
    if (this.scanLeft <= 0) return;
    this.scanLeft -= dt;
    this.scanned += dt;
    for (const spec of this.specs) {
      if (this.scanned >= spec.foundAfter && !this.find(spec.id)) this.add(spec);
    }
    const newRssi =
      Math.floor(this.time / RSSI_PERIOD_S) !== Math.floor(before / RSSI_PERIOD_S);
    if (this.scanLeft <= 0 || newRssi) this.changed = true;
  }

  /** The snapshot, if it changed since the last call. */
  takeChange(): SensorDiscovered | null {
    if (!this.changed) return null;
    this.changed = false;
    return this.snapshot();
  }

  snapshot(): SensorDiscovered {
    return {
      scanning: this.scanLeft > 0,
      remembered: false,
      devices: this.devices.map((d) => this.describe(d)),
    };
  }

  startScan(durationS: number): string | null {
    if (this.bluetoothOff) return 'Bluetooth is off. Turn it on and search again.';
    if (this.scanLeft <= 0) this.scanned = 0;
    this.scanLeft = durationS;
    this.changed = true;
    return null;
  }

  stopScan(): void {
    if (this.scanLeft <= 0) return;
    this.scanLeft = 0;
    this.changed = true;
  }

  connect(id: string, role: DeviceRole): string | null {
    const device = this.find(id);
    if (!device) return `unknown device: ${id}`;
    if (!device.spec.roles.includes(role)) return `${device.spec.name} can't be used as ${role}`;
    if (device.activeRoles.includes(role) && device.state === 'connected') return null;
    for (const other of this.devices) {
      if (other !== device) this.release(other, role);
    }
    if (!device.activeRoles.includes(role)) device.activeRoles.push(role);
    this.attempt(device);
    return null;
  }

  disconnect(id: string, role?: DeviceRole): string | null {
    const device = this.find(id);
    if (!device) return `unknown device: ${id}`;
    for (const r of role ? [role] : [...device.activeRoles]) this.release(device, r);
    return null;
  }

  isConnected(role: DeviceRole): boolean {
    return this.devices.some((d) => d.state === 'connected' && d.activeRoles.includes(role));
  }

  /** Of the trainer in use, once it is connected. */
  get trainer(): Abilities | null {
    const inUse = this.devices.find(
      (d) => d.state === 'connected' && d.activeRoles.includes('trainer'),
    );
    return inUse?.spec.abilities ?? null;
  }

  measures(what: Measured): boolean {
    return this.devices.some((d) => d.state === 'connected' && d.spec.measures.includes(what));
  }

  private advance(device: Device): void {
    this.changed = true;
    if (device.state === 'failed') {
      this.attempt(device);
    } else if (device.failures > 0) {
      device.failures--;
      device.state = 'failed';
      device.error = NOT_FOUND;
      device.wait = RETRY_S;
    } else {
      device.state = 'connected';
      device.error = null;
    }
  }

  private attempt(device: Device): void {
    device.state = 'connecting';
    device.error = null;
    device.wait = device.failures > 0 ? GIVE_UP_S : CONNECT_S;
    this.changed = true;
  }

  private release(device: Device, role: DeviceRole): void {
    if (!device.activeRoles.includes(role)) return;
    device.activeRoles = device.activeRoles.filter((r) => r !== role);
    if (device.activeRoles.length === 0) {
      device.state = 'available';
      device.error = null;
    }
    this.changed = true;
  }

  private find(id: string): Device | undefined {
    return this.devices.find((d) => d.spec.id === id);
  }

  private add(spec: Spec): Device {
    const device: Device = {
      spec,
      state: 'available',
      error: null,
      activeRoles: [],
      failures: spec.failures,
      wait: 0,
    };
    this.devices.push(device);
    this.changed = true;
    return device;
  }

  private describe(device: Device): DiscoveredDevice {
    const { id, name, roles, services, rssi, measures, note } = device.spec;
    const connected = device.state === 'connected';
    return {
      id,
      name,
      kind: roles[0],
      rssi: rssi + Math.round(3 * Math.sin(this.time + rssi)),
      connected,
      services: [...services],
      state: device.state,
      error: device.error,
      roles: [...roles],
      active_roles: [...device.activeRoles],
      measures: connected ? [...measures] : [],
      quiet: false,
      note: connected ? (note ?? null) : null,
    };
  }
}
