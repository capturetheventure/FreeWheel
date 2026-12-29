import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MockProfiles } from '../net/mockProfiles';
import type { ClientCommand, Ride, ServerMessage, TelemetryState } from '../net/protocol';
import { SourceEvents, type TelemetrySource } from '../net/source';
import { kitSetting, type KitName } from '../rider/kit';
import { AppModel } from './model';
import { isBlank } from './riders';
import { DEFAULTS, type Store } from './settings';
import { ViewSettings } from './view';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Message = Pick<ServerMessage, 'type' | 'data'>;

const past = (id: string, label: string | null, profile_id: string | null = null): Ride => ({
  ...{ id, started_at: '2026-12-27T18:30:00+01:00', label, profile_id, rider_name: null },
  ...{ route_name: null, workout: null, duration_s: 60, distance_m: 500, avg_power_w: 200 },
  ...{ max_power_w: 300, avg_hr_bpm: null, avg_cadence_rpm: null, energy_kj: 12 },
  ...{ elevation_gain_m: null, file_path: `/${id}.fit`, screenshots: [], efforts: [] },
});

/** What the bridge remembers, for as many browsers as connect. */
class Bridge {
  readonly pages = new Set<(message: Message) => void>();
  private readonly to = (message: Message) => {
    // Only whoever asked hears of these.
    if (message.type === 'profiles.added' && this.asking) this.asking(message);
    else for (const page of this.pages) page(message);
  };
  readonly profiles = new MockProfiles(this.to);
  private asking: ((message: Message) => void) | null = null;
  rides: Ride[] = [];
  riding: string | null = null;
  sent: ClientCommand[] = [];
  /** An older one says nothing about riders. */
  constructor(readonly knowsRiders = true) {}

  handle(command: ClientCommand, reply: (message: Message) => void): void {
    this.sent.push(command);
    this.asking = reply;
    const refuse = (message: string) =>
      reply({ type: 'error', data: { code: 'not_ready', message, ref_type: command.type } });
    if (this.knowsRiders) this.profiles.handle(command, this.riding, refuse);
    if (command.type === 'rides.get_list') {
      const { profile_id = null } = command.data;
      const rides = this.rides.filter((r) => profile_id === null || r.profile_id === profile_id);
      reply({ type: 'rides.list', data: { rides, has_more: false, before: null, profile_id } });
    }
  }

  last<T extends ClientCommand['type']>(type: T) {
    const last = this.sent.findLast((command) => command.type === type);
    return last && 'data' in last ? last.data : undefined;
  }
}

function browser(items: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(items).map(([k, v]) => [k, JSON.stringify(v)]));
  const store: Store = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
  return { values, store };
}

const OLD = {
  'freewheel.settings': { rider: { riderKg: 82, bikeKg: 9, ftpW: 240 }, ergWatts: 180 },
  'freewheel.view': { kit: 'green' },
};
const OLD_RIDER = { riderKg: 82, bikeKg: 9, ftpW: 240, heightCm: 180, kit: 'green', autoPause: true, difficultyPct: 100, ghost: 'best' };

/** Opens the page. */
function open(bridge: Bridge, { store } = browser(), kit?: KitName) {
  const events = new SourceEvents();
  const emit = (message: Message) => {
    if (events.status.state === 'connected') {
      events.emit({ ...message, v: 1, ts: 0 } as ServerMessage);
    }
  };
  const source: TelemetrySource = {
    kind: 'bridge',
    get status() {
      return events.status;
    },
    start() {},
    stop() {},
    send(command) {
      if (events.status.state !== 'connected') return false;
      queueMicrotask(() => bridge.handle(command, emit));
      return true;
    },
    onMessage: events.onMessage.bind(events),
    onStatus: events.onStatus.bind(events),
  };
  const model = new AppModel(source, store, undefined, undefined, new ViewSettings(store), kit);
  const settle = () => vi.advanceTimersByTimeAsync(1000);
  const telemetry = (change: Partial<TelemetryState> = {}) =>
    emit({
      type: 'telemetry.state',
      data: {
        ...{ power_w: 0, cadence_rpm: 0, speed_mps: 0, hr_bpm: null, distance_m: 0 },
        ...{ gradient_pct: 0, timestamp_ms: 0, route_position_m: null, ride_id: null },
        ...{ session_state: 'not_started', session_elapsed_s: null, profile_id: null },
        auto_paused: false,
        ...change,
      },
    });
  const connect = async () => {
    bridge.pages.add(emit);
    events.setStatus({ state: 'connected' });
    if (bridge.knowsRiders) bridge.profiles.publish();
    telemetry();
    await settle();
  };
  const drop = () => {
    bridge.pages.delete(emit);
    events.setStatus({ state: 'disconnected', retryAt: 0 });
  };
  const names = () => model.state.riders?.profiles.map(({ name }) => name) ?? [];
  const active = () =>
    model.state.riders?.profiles.find((p) => p.id === model.state.riders?.activeId)?.name ?? null;
  return { model, emit, telemetry, connect, drop, settle, names, active };
}

it('makes the first rider from what this browser has, named as the rides are', async () => {
  const bridge = new Bridge();
  const later = past('6', 'Tuesday Z2');
  bridge.rides = [later, past('5', 'robin'), past('4', null), past('3', 'Robin ')];
  const mine = browser(OLD);
  const page = open(bridge, mine);
  await page.connect();
  expect([page.names(), page.active()]).toEqual([['robin'], 'robin']);
  expect(page.model.state.rider).toEqual(OLD_RIDER);
  expect(page.model.state.riders!.leftover).toBeNull();
  // What an older page of this browser goes by is still there.
  expect(JSON.parse(mine.values.get('freewheel.settings')!)).toEqual(OLD['freewheel.settings']);
  expect(JSON.parse(mine.values.get('freewheel.view')!).kit).toBe('green');
  // And the page comes back to the same rider, without making another one.
  const again = open(bridge, mine);
  await again.connect();
  expect([again.names(), again.active()]).toEqual([['robin'], 'robin']);
});

it('calls the first rider something without any rides, and with defaults', async () => {
  const page = open(new Bridge());
  await page.connect();
  expect(page.active()).toBe('Rider');
  expect(page.model.state.rider).toEqual(DEFAULTS.rider);
});

it('loses nothing when a second browser had other settings', async () => {
  const bridge = new Bridge();
  const tv = open(bridge);
  await tv.connect();
  const mine = browser(OLD);
  const laptop = open(bridge, mine);
  await laptop.connect();
  expect(laptop.active()).toBe('Rider');
  expect(laptop.model.state.riders!.leftover).toEqual(OLD_RIDER);
  // Not forgotten by a reload, and not offered where there was nothing to lose.
  const reloaded = open(bridge, mine);
  await reloaded.connect();
  expect(reloaded.model.state.riders!.leftover).toEqual(OLD_RIDER);
  expect(tv.model.state.riders!.leftover).toBeNull();

  // What this browser never had, it doesn't change.
  tv.model.setRider({ difficultyPct: 60 });
  await tv.settle();
  reloaded.model.settleLeftover(true);
  await reloaded.settle();
  expect(reloaded.model.state.riders!.leftover).toBeNull();
  expect(tv.model.state.rider).toEqual({ ...OLD_RIDER, difficultyPct: 60 });
  // Changing the rider later doesn't bring the offer back.
  reloaded.model.setRider({ ftpW: 260 });
  await reloaded.settle();
  expect(reloaded.model.state.riders!.leftover).toBeNull();
});

it('survives two browsers coming first at the same time', async () => {
  const bridge = new Bridge();
  const one = open(bridge, browser(OLD));
  const two = open(bridge);
  await Promise.all([one.connect(), two.connect()]);
  expect(one.names()).toEqual(['Rider']);
  expect([one.active(), two.active()]).toEqual(['Rider', 'Rider']);
  expect(one.model.state.notices).toEqual({});
  expect(two.model.state.notices).toEqual({});
});

async function withTwo(items: Record<string, unknown> = OLD, kit?: KitName) {
  const bridge = new Bridge();
  bridge.rides = [past('1', 'Tom')];
  const mine = browser(items);
  const page = open(bridge, mine, kit);
  await page.connect();
  const anna = {
    ...{ riderKg: 60, bikeKg: 7, ftpW: 190, heightCm: 168, kit: 'white' as const },
    ...{ autoPause: true, difficultyPct: 100, ghost: 'best' },
  };
  page.model.open('riders');
  page.model.addRider('Anna', anna);
  await page.settle();
  const [tomId, annaId] = page.model.state.riders!.profiles.map(({ id }) => id) as [string, string];
  return { bridge, mine, page, anna, tomId, annaId };
}

it('switches everything at once, and each ride carries its rider', async () => {
  const { bridge, mine, page, anna, tomId, annaId } = await withTwo();
  const { model } = page;
  expect([page.active(), model.state.panel]).toEqual(['Anna', null]);
  expect(model.state.rider).toEqual(anna);
  page.emit({ type: 'workouts.list', data: { workouts: [] } });
  model.startRide();
  await page.settle();
  expect(bridge.last('session.start')).toEqual({
    ...{ rider_mass_kg: 60, bike_mass_kg: 7, ftp_w: 190, profile_id: annaId },
  });
  model.chooseRider(tomId);
  expect(model.state.rider).toEqual(OLD_RIDER);
  model.startRide();
  await page.settle();
  expect(bridge.last('session.start')).toMatchObject({
    ...{ rider_mass_kg: 82, ftp_w: 240, profile_id: tomId },
  });
  // Each browser has its own.
  const tablet = open(bridge);
  await tablet.connect();
  expect(tablet.active()).toBeNull();
  tablet.model.startRide();
  expect(tablet.model.state.panel).toBe('riders');
  tablet.model.chooseRider(annaId);
  const reloaded = open(bridge, mine);
  await reloaded.connect();
  expect([tablet.active(), reloaded.active()]).toEqual(['Anna', 'Tom']);
});

it("doesn't give a new rider the ghost of the one they were made from", async () => {
  const { bridge, page, anna } = await withTwo();
  page.model.open('riders');
  page.model.addRider('Eva', { ...anna, ghost: '2026-12-27_18-30-00_anna' });
  await page.settle();
  expect(page.active()).toBe('Eva');
  expect(page.model.state.rider).toEqual(anna);
  // Not even by name: a bridge from before there were ghosts would refuse the rider.
  expect(bridge.last('profiles.add')).not.toHaveProperty('ghost');
});

it('keeps the rider during a ride, and shows whoever is riding in every window', async () => {
  const { bridge, page, anna, tomId, annaId } = await withTwo();
  const tablet = open(bridge);
  await tablet.connect();
  tablet.model.chooseRider(tomId);
  bridge.riding = annaId;
  for (const window of [page, tablet]) {
    window.telemetry({ session_state: 'riding', ride_id: 'r', profile_id: annaId });
    window.model.open('riders');
    expect(window.model.state.panel).toBeNull();
    window.model.chooseRider(tomId);
    expect(window.model.state.rider).toEqual(anna);
  }
  // A kit chosen during the ride is the one of whoever is riding.
  tablet.model.setRider({ kit: 'yellow' });
  await tablet.settle();
  expect(page.model.state.rider.kit).toBe('yellow');
  for (const window of [page, tablet]) window.telemetry();
  expect(page.active()).toBe('Anna');
  expect(tablet.active()).toBe('Tom');
  expect(tablet.model.state.rider).toEqual(OLD_RIDER);
});

it('keeps the ride settings apart for each rider, also when several windows change them', async () => {
  const { bridge, page, tomId, annaId } = await withTwo();
  const { model } = page;
  model.openSettings('riding');
  expect([model.state.panel, model.state.riderName]).toEqual(['settings', 'Anna']);
  for (const difficultyPct of [90, 80, 70]) model.setRider({ difficultyPct });
  model.open(null);
  model.chooseRider(tomId); // at once, with the change still waiting
  expect(model.state.rider).toMatchObject({ autoPause: true, difficultyPct: 100 });
  model.setRider({ autoPause: false });
  await page.settle();

  const tablet = open(bridge);
  await tablet.connect();
  expect(tablet.model.state.riderName).toBeNull(); // whose? the settings ask
  tablet.model.chooseRider(annaId);
  expect(tablet.model.state.rider).toMatchObject({ autoPause: true, difficultyPct: 70 });
  tablet.model.chooseRider(tomId);
  expect(tablet.model.state.rider).toMatchObject({ autoPause: false, difficultyPct: 100 });

  // Whoever is riding has the say, whoever this window is for.
  bridge.riding = annaId;
  tablet.telemetry({ session_state: 'riding', ride_id: 'r', profile_id: annaId });
  expect(tablet.model.state.riderName).toBe('Anna');
  tablet.model.setRider({ difficultyPct: 50 });
  await tablet.settle();
  expect(bridge.last('profiles.change')).toEqual({ profile_id: annaId, trainer_difficulty_pct: 50 });
});

it('gives a rider remembered by an older page the settings that are new since', async () => {
  const profile = {
    ...{ id: 'mock-1', name: 'Tom', rider_mass_kg: 82, bike_mass_kg: 9, ftp_w: 240, kit: 'green' },
  };
  const mine = browser({ 'freewheel.rider': { id: 'mock-1', profile, leftover: false } });
  // The bridge has lost its riders, so this one comes back from the browser.
  const page = open(new Bridge(), mine);
  await page.connect();
  expect(page.active()).toBe('Tom');
  expect(page.model.state.rider).toEqual(OLD_RIDER);
  expect(page.model.state.riders!.profiles).toEqual([
    { ...profile, height_cm: 180, auto_pause: true, trainer_difficulty_pct: 100, ghost: 'best' },
  ]);

  // Damaged: the next best is a new rider, not one with holes.
  mine.values.set('freewheel.rider', JSON.stringify({ id: 'x', profile: { name: 'Tom' } }));
  const damaged = open(new Bridge(), mine);
  await damaged.connect();
  expect(damaged.model.state.rider).toEqual(DEFAULTS.rider);
});

it('collects quick changes, and sends them before a ride starts', async () => {
  const { bridge, page, annaId } = await withTwo();
  const count = () => bridge.sent.filter(({ type }) => type === 'profiles.change').length;
  for (const ftpW of [195, 200, 205]) page.model.setRider({ ftpW });
  page.model.setRider({ kit: 'blue' });
  expect(page.model.state.rider).toMatchObject({ ftpW: 205, kit: 'blue' });
  expect(count()).toBe(0);
  await page.settle();
  expect(count()).toBe(1);
  expect(bridge.last('profiles.change')).toEqual({ profile_id: annaId, ftp_w: 205, kit: 'blue' });
  page.model.setRider({ ftpW: 210 });
  page.model.startRide();
  await page.settle();
  expect(bridge.sent.slice(-2).map(({ type }) => type)).toEqual(['profiles.change', 'session.start']);
});

it('sends a change made without a connection when it is back', async () => {
  const { bridge, page, annaId } = await withTwo();
  page.drop();
  page.model.setRider({ ftpW: 230 });
  await page.settle();
  expect(page.model.state.rider.ftpW).toBe(230);
  await page.connect();
  expect(bridge.profiles.find(annaId)?.ftp_w).toBe(230);
  expect(page.model.state.rider.ftpW).toBe(230);
});

it('takes back what the bridge refuses, and says why', async () => {
  const { page, annaId } = await withTwo();
  page.model.editRider(annaId, 'tom', page.model.state.rider);
  expect(page.active()).toBe('tom');
  await page.settle();
  expect(page.active()).toBe('Anna');
  expect(page.model.state.notices.riders).toContain('already');
  page.model.open('riders');
  page.model.addRider('ANNA', DEFAULTS.rider);
  await page.settle();
  expect(page.model.state).toMatchObject({ panel: 'riders', addingRider: false });
  expect(page.model.state.notices.riders).toContain('already');
});

it('changes the FTP of whose test it was', async () => {
  const { bridge, page, tomId, annaId } = await withTwo();
  page.model.setRider({ ftpW: 250 }, tomId);
  await page.settle();
  expect(bridge.profiles.find(tomId)?.ftp_w).toBe(250);
  expect(bridge.profiles.find(annaId)?.ftp_w).toBe(190);
  expect(page.model.state.rider.ftpW).toBe(190);
});

it('goes on with whoever is left when a rider is deleted', async () => {
  const { bridge, page, tomId, annaId } = await withTwo();
  page.model.removeRider(annaId);
  await page.settle();
  expect(page.active()).toBe('Tom');
  page.model.removeRider(tomId);
  await page.settle();
  expect([page.names(), page.model.state.notices.riders]).toEqual([
    ['Tom'],
    expect.stringContaining('last'),
  ]);
  expect(bridge.profiles.find(tomId)).toBeDefined();
});

it('brings the rider back if the bridge has lost its file', async () => {
  const { mine, page, anna } = await withTwo();
  page.drop();
  const fresh = open(new Bridge(), mine);
  await fresh.connect();
  expect([fresh.names(), fresh.model.state.rider]).toEqual([['Anna'], anna]);
});

it('shows the rides of the active rider first', async () => {
  const { bridge, page, tomId, annaId } = await withTwo();
  bridge.rides = [past('3', null, annaId), past('2', null, tomId)];
  const ids = () => page.model.state.rides?.list.map(({ id }) => id);
  page.model.open('rides');
  await page.settle();
  expect([page.model.state.ridesOf, ids()]).toEqual([annaId, ['3']]);
  page.model.showRidesOf(null);
  await page.settle();
  expect(ids()).toEqual(['3', '2']);
  page.model.showRidesOf(tomId);
  page.model.showRidesOf(annaId);
  await page.settle();
  expect(ids()).toEqual(['3']);
  // Someone else's ride has just been saved.
  page.emit({ type: 'rides.updated', data: past('4', null, tomId) });
  expect(ids()).toEqual(['3']);
  page.emit({ type: 'rides.updated', data: past('5', null, annaId) });
  expect(ids()).toEqual(['5', '3']);
  // Looking at one and going back doesn't change whose they are.
  page.model.showRidesOf(null);
  await page.settle();
  page.model.viewRide(bridge.rides[1]!);
  page.model.dismissSummary();
  await page.settle();
  expect([page.model.state.panel, page.model.state.ridesOf]).toEqual(['rides', null]);
});

it('has just the one rider of this browser with an older bridge', async () => {
  const bridge = new Bridge(false);
  bridge.rides = [past('1', 'robin')];
  const mine = browser(OLD);
  const page = open(bridge, mine);
  await page.connect();
  expect(page.model.state).toMatchObject({ riders: null, rider: OLD_RIDER });
  page.model.setRider({ riderKg: 81, kit: 'white' });
  page.model.open('riders'); // to change the one there is
  expect(page.model.state.panel).toBe('riders');
  page.model.startRide();
  page.model.open('rides');
  await page.settle();
  // Nothing in there that such a bridge would refuse.
  expect(bridge.last('session.start')).toEqual({
    ...{ rider_mass_kg: 81, bike_mass_kg: 9 },
  });
  expect(bridge.last('rides.get_list')).toEqual({ limit: 20 });
  expect(bridge.sent.some(({ type }) => type.startsWith('profiles.'))).toBe(false);
  expect(page.model.state.rides?.list).toHaveLength(1);
  const again = open(bridge, mine);
  expect(again.model.state.rider).toEqual({ ...OLD_RIDER, riderKg: 81, kit: 'white' });
});

it('lets the kit in the address come first, without giving it to the rider', async () => {
  const { bridge, page, tomId } = await withTwo(OLD, 'yellow');
  expect(bridge.profiles.find(tomId)?.kit).toBe('green');
  page.drop();
  const again = open(bridge, browser(), 'yellow');
  await again.connect();
  again.model.chooseRider(tomId);
  expect(again.model.state.rider.kit).toBe('green');

  const local = open(new Bridge(false), browser(OLD), 'yellow');
  await local.connect();
  expect(local.model.state.rider.kit).toBe('yellow');
  local.model.setRider({ ftpW: 250 });
  expect(local.model.state.rider.kit).toBe('yellow');
  local.model.setRider({ kit: 'white' });
  expect(local.model.state.rider.kit).toBe('white');
  for (const address of ['', 'kit=', 'kit=toString']) {
    expect(kitSetting(new URLSearchParams(address))).toEqual({});
  }
});

it('keeps the kit in the address when the first rider is made', async () => {
  const bridge = new Bridge();
  const page = open(bridge, browser(OLD), 'yellow');
  await page.connect();
  expect(page.active()).toBe('Rider');
  expect(page.model.state.rider.kit).toBe('yellow');
  expect(page.model.state.riders!.profiles[0]!.kit).toBe('green');
  // Somebody added by hand comes in what was chosen for them.
  page.model.addRider('Anna', { ...DEFAULTS.rider, kit: 'white' });
  await page.settle();
  expect(page.model.state.rider.kit).toBe('white');
});

it('takes no name from a ride that the bridge would refuse', async () => {
  const bridge = new Bridge();
  bridge.rides = [past('3', '\u200b'), past('2', '\u200b'), past('1', `${'a'.repeat(39)}🚴🚴`)];
  const page = open(bridge);
  await page.connect();
  expect(page.active()).toBe(`${'a'.repeat(39)}🚴`);
  for (const blank of ['', ' ', '\u200b', '\u200c \u200d']) expect(isBlank(blank)).toBe(true);
  for (const name of ['A', '漢', '🚴', '-']) expect(isBlank(name)).toBe(false);
});

it('survives damaged storage and kits it does not know', async () => {
  for (const saved of ['x', 7, { id: 3 }, { id: 'a', profile: { name: 9 } }]) {
    const page = open(new Bridge(), browser({ 'freewheel.rider': saved }));
    await page.connect();
    expect(page.active()).toBe('Rider');
  }
  const { page, annaId } = await withTwo();
  const newer = page.model.state.riders!.profiles.map((p) => ({ ...p, kit: 'tartan' }));
  page.emit({ type: 'profiles.list', data: { profiles: newer } });
  expect(page.model.state.rider.kit).toBe('blue');
  expect(page.model.state.riders!.activeId).toBe(annaId);
});
