import { DEFAULT_KIT_NAME, isKitName } from '../rider/kit';
import {
  parseProfile,
  type ClientCommand,
  type Ride,
  type RiderProfile,
  type RiderSettings,
} from '../net/protocol';
import { DEFAULTS, type Rider, type Store } from './settings';

/** The same as in `bridge/messages.py`. */
export const MAX_NAME = 40;
/** Someone holding a button counts through many values. The bridge gets where it ends up. */
const SETTLE_MS = 400;
/** For the first rider, if no earlier ride says what they are called. */
const NAMELESS = 'Rider';
const RIDES_TO_LOOK_AT = 50;

/** Nothing in it that can be seen. The bridge refuses such a name. */
export const isBlank = (name: string): boolean => !/[^\p{C}\p{Z}]/u.test(name);

/** What the screens know of the riders. */
export interface Riders {
  profiles: RiderProfile[];
  /** Whose settings are in use in this browser. `null`: there are several and nobody has said. */
  activeId: string | null;
  /**
   * What this browser had from before there were riders, as long as no rider
   * has these settings and nobody has said what to do with them.
   */
  leftover: Rider | null;
}

/** What this browser remembers. The copy brings a rider back if the bridge has lost all of them. */
interface Memory {
  id: string;
  profile: RiderProfile | null;
  /** Nobody has said yet what to do with the settings from before. */
  leftover: boolean;
}

interface Host {
  store: Store | null;
  /** The mock's riders mustn't push out those of the bridge. */
  key: string;
  send: (command: ClientCommand) => boolean;
  /** The rider of this browser alone, from before there were profiles. */
  local: () => Rider;
  changed: () => void;
}

/**
 * The riders the bridge keeps, and which of them this browser is for. With a
 * bridge that has none, it is the one rider kept in this browser.
 */
export class RiderBook {
  private profiles: RiderProfile[] | null = null;
  /** The bridge has said something about riders since we connected. */
  private heard = false;
  private activeId: string | null = null;
  private memory: Memory | null;
  private riding: string | null = null;
  /** Shown already; the bridge hasn't confirmed it. */
  private edit: { id: string; change: Partial<RiderSettings>; sent: boolean } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Making the first rider: looking for their name, then waiting for the answer. */
  private founding: 'naming' | 'adding' | null = null;
  /** Once per connection, or a bridge that can't write its file would be asked forever. */
  private founded = false;

  constructor(private readonly host: Host) {
    this.memory = this.recall();
  }

  /** `null` while there are none: with an older bridge, and before the first has been made. */
  get state(): Riders | null {
    const profiles = this.shown();
    if (profiles.length === 0) return null;
    return { profiles, activeId: this.activeId, leftover: this.leftover() };
  }

  /** Whoever is riding, also if another window started the ride; otherwise the active one. */
  get current(): RiderProfile | null {
    const by = (id: string | null) => this.shown().find((profile) => profile.id === id);
    return by(this.riding) ?? by(this.activeId) ?? null;
  }

  get rider(): Rider {
    const { current } = this;
    return current ? riderOf(current) : this.host.local();
  }

  /** The first rider is being made. */
  get busy(): boolean {
    return this.founding !== null;
  }

  // --- What the screens ask for ----------------------------------------------

  choose(id: string): void {
    this.flush();
    this.activate(id);
    this.host.changed();
  }

  /** Of the current rider, or of the one with this id. False if there is none to change. */
  change(change: Partial<Rider> & { name?: string }, id = this.current?.id): boolean {
    if (id === undefined || !this.profiles?.some((profile) => profile.id === id)) return false;
    if (this.edit && this.edit.id !== id) this.flush();
    const before = this.edit?.id === id ? this.edit.change : {};
    this.edit = { id, change: { ...before, ...settingsOf(change) }, sent: false };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), SETTLE_MS);
    this.host.changed();
    return true;
  }

  /** Becomes the active one when the bridge has confirmed it. */
  add(name: string, rider: Rider): boolean {
    // They begin with their own best ride, whomever they were made from. Besides, a bridge from
    // before the ghost would refuse a rider who has one.
    const { ghost: _, ...settings } = settingsOf(rider);
    return this.host.send({
      type: 'profiles.add',
      data: { name, ...(settings as Omit<RiderSettings, 'name' | 'ghost'>) },
    });
  }

  remove(id: string): boolean {
    return this.host.send({ type: 'profiles.remove', data: { profile_id: id } });
  }

  forgetLeftover(): void {
    if (this.memory) this.remember({ ...this.memory, leftover: false });
    this.host.changed();
  }

  /** Sends what is still waiting. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.edit || this.edit.sent) return;
    const { id, change } = this.edit;
    const sent = this.host.send({ type: 'profiles.change', data: { profile_id: id, ...change } });
    this.edit = { id, change, sent };
  }

  // --- What the bridge says ---------------------------------------------------

  onConnected(): void {
    this.heard = false;
    this.founded = false;
  }

  onDisconnected(): void {
    this.founding = null;
    if (this.edit) this.edit = { ...this.edit, sent: false }; // it may not have arrived
  }

  /** The bridge sends its list before the first telemetry, or it has none. */
  onTelemetry(profileId: string | null): void {
    if (!this.heard && this.profiles !== null) {
      this.profiles = null;
      this.edit = null;
      this.host.changed();
    }
    this.heard = true;
    if (profileId === this.riding) return;
    this.riding = profileId;
    this.host.changed();
  }

  onList(profiles: RiderProfile[]): void {
    this.heard = true;
    this.profiles = profiles;
    if (this.edit && this.timer === undefined) {
      if (this.edit.sent) this.edit = null;
      else this.flush(); // made while there was no connection
    }
    if (profiles.length === 0) this.found();
    else {
      if (this.founding === 'naming') this.founding = null;
      const active = this.activeId ?? this.memory?.id;
      if (profiles.some(({ id }) => id === active)) this.activate(active!);
      else this.pick(profiles);
    }
    this.host.changed();
  }

  onAdded(id: string): void {
    this.founding = null;
    if (this.profiles?.some((profile) => profile.id === id)) this.activate(id);
    this.host.changed();
  }

  /** True if these were asked for here, to look for a name. */
  onRides(rides: Ride[]): boolean {
    if (this.founding !== 'naming') return false;
    this.founding = 'adding';
    this.add(nameFrom(rides) ?? NAMELESS, this.host.local());
    return true;
  }

  /** True if it was the answer to something asked here, unknown to the rider. */
  onRefused(type: ClientCommand['type']): boolean {
    if (type === 'rides.get_list') return this.onRides([]);
    if (type === 'profiles.change') {
      if (this.edit?.sent) this.edit = null;
      this.host.changed();
    }
    // Another browser may have been faster. The list that follows says so.
    const expected = type === 'profiles.add' && this.founding === 'adding';
    if (expected) this.founding = null;
    return expected;
  }

  /** Another window of this browser chose someone. */
  adopt(): void {
    this.memory = this.recall();
    const { memory } = this;
    if (memory && this.profiles?.some(({ id }) => id === memory.id)) this.activeId = memory.id;
    this.host.changed();
  }

  // --- Inside --------------------------------------------------------------------

  private shown(): RiderProfile[] {
    const { edit } = this;
    const profiles = this.profiles ?? [];
    return edit ? profiles.map((p) => (p.id === edit.id ? { ...p, ...edit.change } : p)) : profiles;
  }

  /** The first rider gets what this browser already has. */
  private found(): void {
    this.activeId = null;
    if (this.founded || this.founding) return;
    this.founded = true;
    const lost = this.memory?.profile;
    if (lost) {
      this.founding = 'adding';
      this.add(lost.name, riderOf(lost));
      return;
    }
    this.founding = 'naming';
    this.host.send({ type: 'rides.get_list', data: { limit: RIDES_TO_LOOK_AT } });
  }

  /** Without asking, only if there is no doubt. */
  private pick(profiles: RiderProfile[]): void {
    this.activeId = null;
    const same = profiles.filter((profile) => isSame(riderOf(profile), this.host.local()));
    const known = this.memory === null && !isDefault(this.host.local()) && same.length === 1;
    if (profiles.length === 1) this.activate(profiles[0]!.id);
    else if (known) this.activate(same[0]!.id);
  }

  private activate(id: string): void {
    const leftover = this.leftover() !== null;
    this.activeId = id;
    const profile = this.profiles!.find((p) => p.id === id)!;
    this.remember({ id, profile, leftover });
  }

  private leftover(): Rider | null {
    const local = this.host.local();
    if (!this.profiles || (this.memory && !this.memory.leftover) || isDefault(local)) return null;
    return this.shown().some((profile) => isSame(riderOf(profile), local)) ? null : local;
  }

  private remember(memory: Memory): void {
    if (JSON.stringify(memory) === JSON.stringify(this.memory)) return;
    this.memory = memory;
    try {
      this.host.store?.setItem(this.host.key, JSON.stringify(memory));
    } catch {
      // Storage full or blocked: the choice still holds for this visit.
    }
  }

  private recall(): Memory | null {
    try {
      const saved = JSON.parse(this.host.store?.getItem(this.host.key) ?? 'null');
      if (typeof saved?.id !== 'string') return null;
      return { id: saved.id, profile: remembered(saved.profile), leftover: saved.leftover === true };
    } catch {
      return null; // not ours, or damaged
    }
  }
}

/** `null` if there is none, or a damaged one. Who was active still counts then. */
function remembered(profile: unknown): RiderProfile | null {
  try {
    return parseProfile(profile as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** For the screens, the simulation and the figure on the road. A new setting goes here too. */
export function riderOf(profile: RiderProfile): Rider {
  const { rider_mass_kg, bike_mass_kg, ftp_w, height_cm, kit } = profile;
  return {
    riderKg: rider_mass_kg,
    bikeKg: bike_mass_kg,
    ftpW: ftp_w,
    heightCm: height_cm,
    kit: isKitName(kit) ? kit : DEFAULT_KIT_NAME,
    autoPause: profile.auto_pause,
    difficultyPct: profile.trainer_difficulty_pct,
    ghost: profile.ghost,
  };
}

function settingsOf(rider: Partial<Rider> & { name?: string }): Partial<RiderSettings> {
  const { name, riderKg, bikeKg, ftpW, heightCm, kit, autoPause, difficultyPct, ghost } = rider;
  return {
    ...(name === undefined ? {} : { name }),
    ...(riderKg === undefined ? {} : { rider_mass_kg: riderKg }),
    ...(bikeKg === undefined ? {} : { bike_mass_kg: bikeKg }),
    ...(ftpW === undefined ? {} : { ftp_w: ftpW }),
    ...(heightCm === undefined ? {} : { height_cm: heightCm }),
    ...(kit === undefined ? {} : { kit }),
    ...(autoPause === undefined ? {} : { auto_pause: autoPause }),
    ...(difficultyPct === undefined ? {} : { trainer_difficulty_pct: difficultyPct }),
    ...(ghost === undefined ? {} : { ghost }),
  };
}

/** Without the ride settings: no browser had any from before there were riders. */
const isSame = (a: Rider, b: Rider): boolean =>
  (['riderKg', 'bikeKg', 'ftpW', 'heightCm', 'kit'] as const).every((key) => a[key] === b[key]);

const isDefault = (rider: Rider): boolean => isSame(rider, DEFAULTS.rider);

/** What most of the rides are called, of several the latest: that is a name rather than a title. */
function nameFrom(rides: Ride[]): string | null {
  const names = new Map<string, { name: string; count: number }>();
  for (const { label, profile_id } of rides) {
    // By characters: half of an emoji is nothing the bridge takes.
    const name = [...(label?.trim() ?? '')].slice(0, MAX_NAME).join('').trim();
    if (isBlank(name) || profile_id !== null) continue;
    const known = names.get(name.toLowerCase());
    if (known) known.count++;
    else names.set(name.toLowerCase(), { name, count: 1 });
  }
  let best: { name: string; count: number } | null = null;
  for (const entry of names.values()) if (!best || entry.count > best.count) best = entry;
  return best?.name ?? null;
}
