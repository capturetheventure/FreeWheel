import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { MockRide } from './mockRide';
import { MockRoutes } from './mockRoutes';
import type { BiomeName, ClientCommand, RoutesList, ServerMessage } from './protocol';

const TRACK = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Dam &amp; back</name><trkseg>
  <trkpt lat="47.0" lon="11.0"><ele>500</ele></trkpt>
  <trkpt lon="11.01" lat="47.0"><ele>530</ele></trkpt></trkseg></trk></gpx>`;

async function setup() {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const refusals: string[] = [];
  const change = vi.fn();
  const routes = new MockRoutes((message) => void seen.push(message), change);
  await routes.load();
  const state = { riding: false };
  const send = (command: ClientCommand) =>
    routes.handle(command, state.riding, (why) => void refusals.push(why));
  const add = (text: string) =>
    send({ type: 'routes.add', data: { file_name: 'x.gpx', content: btoa(text) } });
  const last = <T>(type: ServerMessage['type']) =>
    seen.findLast((message) => message.type === type)?.data as T;
  return { routes, seen, refusals, change, state, send, add, last };
}

it('offers the shipped routes with the figures the bridge gives', async () => {
  const { routes } = await setup();
  const { routes: list, selected } = routes.list();
  expect(selected).toBe('demo-loop');
  expect(list.map(({ id }) => id)).toEqual([
    ...['demo-loop', 'polder-ring', 'saltbush-straight', 'heather-hills'],
    ...['cuttlebone-coast', 'ember-dome', 'lantern-head', 'three-walls', 'larch-pass', 'long-way-round'],
  ]);
  const pass = list.find(({ id }) => id === 'larch-pass')!;
  expect(pass).toMatchObject({ name: 'Larch Pass', is_loop: true, source: 'standard' });
  expect(pass.description).toBeTruthy();
  expect(Math.abs(pass.total_distance_m - 18_790)).toBeLessThan(10);
  expect(pass.climbing_m).toBeCloseTo(584, -1);
  expect(Math.abs(pass.steepest_pct - 9)).toBeLessThan(0.3);
});

it('lists the routes the bridge ships, in its order', async () => {
  const { routes } = await setup();
  const python = readFileSync(new URL('../../../routes/__init__.py', import.meta.url), 'utf8');
  const shipped = [...python.matchAll(/"([\w-]+)\.gpx"/g)].map((m) => m[1]!);
  expect(routes.list().routes.map(({ id }) => id)).toEqual(shipped);
});

it('gives every route the landscape that the bridge gives it', async () => {
  const { routes, add, last } = await setup();
  const elsewhere = routes.list().routes.filter(({ biome }) => biome !== 'countryside');
  expect(elsewhere.map(({ id, biome }) => [id, biome])).toEqual([
    ['saltbush-straight', 'outback'],
    ['cuttlebone-coast', 'coast'],
    ['ember-dome', 'outback'],
    ['lantern-head', 'coast'],
    ['larch-pass', 'alpine'],
  ]);
  // By its heights: the same limits as in `tests/test_routes.py`.
  const climb = (from: number, to: number, extra = '') => {
    const point = (lon: number, ele: number) =>
      `<trkpt lat="47.0" lon="${lon}"><ele>${ele}</ele></trkpt>`;
    const track = [point(11, from), point(11.01, from), point(11.09, to), point(11.1, to)];
    add(`<gpx><trk>${extra}<trkseg>${track.join('')}</trkseg></trk></gpx>`);
    return last<RoutesList>('routes.list').routes.at(-1)!.biome;
  };
  expect(climb(1100, 1500)).toBe('alpine');
  expect(climb(1101, 1500)).toBe('countryside');
  expect(climb(1000, 1499)).toBe('countryside');
  expect(climb(450, 460)).toBe('countryside'); // the outback and the coast have to be asked for
  expect(climb(1, 2, '<extensions><biome xmlns="urn:x">alpine</biome></extensions>')).toBe('alpine');
});

it('changes the road, and not during a ride', async () => {
  const { send, change, last, refusals, state } = await setup();
  send({ type: 'routes.select', data: { route_id: 'larch-pass' } });
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'larch-pass' }));
  expect(last('route.loaded')).toMatchObject({ id: 'larch-pass' });
  send({ type: 'routes.select', data: { route_id: null } });
  expect(change).toHaveBeenLastCalledWith(null);
  expect(last<RoutesList>('routes.list').selected).toBeNull();
  state.riding = true;
  send({ type: 'routes.select', data: { route_id: 'larch-pass' } });
  expect(refusals).toHaveLength(1);
  expect(last<RoutesList>('routes.list').selected).toBeNull();
});

it('adds a file once, and removes it again', async () => {
  const { add, send, last, refusals } = await setup();
  add(TRACK);
  const { route_id: id } = last<{ route_id: string }>('routes.added');
  expect(last<RoutesList>('routes.list').routes.at(-1)).toMatchObject({
    ...{ id, name: 'Dam & back', source: 'own', is_loop: false },
  });
  add(TRACK);
  expect(last('routes.added')).toEqual({ route_id: id, already_there: true });
  send({ type: 'routes.select', data: { route_id: id } });
  send({ type: 'routes.remove', data: { route_id: id } });
  expect(last<RoutesList>('routes.list')).toMatchObject({ selected: 'demo-loop' });
  expect(last<RoutesList>('routes.list').routes).toHaveLength(10);
  expect(refusals).toEqual([]);
});

it('gives a route the landscape that the rider wants', async () => {
  const { add, routes, send, last, refusals, change, state } = await setup();
  const set = (route_id: string, biome: BiomeName | null) =>
    send({ type: 'routes.set_biome', data: { route_id, biome } });
  const info = (id: string) => routes.list().routes.find((route) => route.id === id);
  set('larch-pass', 'outback');
  expect(info('larch-pass')).toMatchObject({ biome: 'outback', chosen_biome: 'outback' });
  expect(last('route.loaded')).toBeUndefined(); // not the one that is loaded
  set('larch-pass', null);
  expect(info('larch-pass')).toMatchObject({ biome: 'alpine', chosen_biome: null });
  change.mockClear();
  set('demo-loop', 'outback');
  expect(last('route.loaded')).toMatchObject({ id: 'demo-loop', biome: 'outback' });
  expect(change).not.toHaveBeenCalled(); // nobody is moved
  state.riding = true;
  set('demo-loop', null);
  expect(refusals).toHaveLength(1);
  expect(info('demo-loop')!.biome).toBe('outback');
  send({
    type: 'routes.add',
    data: { file_name: 'x.gpx', content: btoa(TRACK), biome: 'outback' },
  });
  expect(last<RoutesList>('routes.list').routes.at(-1)!.chosen_biome).toBe('outback');
  add(TRACK); // there already
  expect(last<RoutesList>('routes.list').routes.at(-1)!.chosen_biome).toBe('outback');
});

it('says what is wrong with a file', async () => {
  const { add, send, refusals } = await setup();
  add('hello');
  add('<gpx><wpt lat="1" lon="1"/></gpx>');
  add(TRACK.replace('11.01', '11.0001'));
  send({ type: 'routes.remove', data: { route_id: 'larch-pass' } });
  expect(refusals.map((why) => why.slice(0, 22))).toEqual([
    "This isn't a GPX file,",
    'There is no track in t',
    'This track is too shor',
    'Only routes you added ',
  ]);
});

it('puts the rider at the start of a new road, or on none', () => {
  const points = [0, 1000].map((d) => ({ distance_m: d, x_m: d, y_m: 0, elevation_m: d / 50 }));
  const ride = new MockRide({ id: 'r', name: 'R', is_loop: false, total_distance_m: 1000, points });
  for (let i = 0; i < 400; i++) ride.step(0.05);
  expect(ride.telemetry(0).route_position_m).toBeGreaterThan(20);
  ride.changeRoute(null);
  ride.freeGradientPct = 3;
  expect(ride.telemetry(0)).toMatchObject({
    ...{ distance_m: 0, speed_mps: 0, route_position_m: null, gradient_pct: 3 },
  });
  ride.start(80);
  expect(ride.stop().elevation_gain_m).toBeNull();
});
