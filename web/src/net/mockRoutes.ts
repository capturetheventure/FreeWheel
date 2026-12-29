import { createProfile } from '../ui/profile';
import { findClimbs } from './mockEfforts';
import { MockGpxError, readGpx, type MockTrack } from './mockGpx';
import type {
  BiomeName,
  ClientCommand,
  RouteInfo,
  RouteLoaded,
  RouteSource,
  RoutesList,
  ServerMessage,
} from './protocol';

/** The files the bridge ships. Only the mock loads them, each as a chunk of its own. */
const FILES = import.meta.glob<string>('../../../routes/data/*.gpx', {
  query: '?raw',
  import: 'default',
});
/** In the bridge's order. */
const STANDARD = [
  'demo-loop',
  'polder-ring',
  'saltbush-straight',
  'heather-hills',
  'cuttlebone-coast',
  'ember-dome',
  'lantern-head',
  'three-walls',
  'larch-pass',
  'long-way-round',
];
const PROFILE_POINTS = 120;
const DURING_RIDE = "The route can't change during a ride. Finish the ride first.";

type Message = Pick<ServerMessage, 'type' | 'data'>;
type Refuse = (message: string) => void;
type AddedFile = Extract<ClientCommand, { type: 'routes.add' }>['data'];

interface Entry {
  info: RouteInfo;
  route: RouteLoaded;
  /** What the landscape is when the rider doesn't choose one. */
  automatic: BiomeName;
}

/**
 * The routes to choose from, as the bridge would offer them. Added ones are
 * gone when the page is reloaded, and so is the choice.
 */
export class MockRoutes {
  private entries: Entry[] = [];
  private current: string | null = null;
  private added = 0;

  constructor(
    private readonly emit: (message: Message) => void,
    /** Puts the rider on another road. */
    private readonly change: (route: RouteLoaded | null) => void,
  ) {}

  async load(): Promise<void> {
    this.entries = await Promise.all(
      STANDARD.map(async (id) => {
        const text = await FILES[`../../../routes/data/${id}.gpx`]!();
        return entry(id, 'standard', readGpx(text, id));
      }),
    );
    this.current = this.entries[0]!.route.id;
    this.change(this.selected);
  }

  get selected(): RouteLoaded | null {
    return this.find(this.current)?.route ?? null;
  }

  list(): RoutesList {
    return { routes: this.entries.map(({ info }) => info), selected: this.current };
  }

  /** False if the command is none of ours. */
  handle(command: ClientCommand, riding: boolean, refuse: Refuse): boolean {
    switch (command.type) {
      case 'routes.get_list':
        this.publish();
        return true;
      case 'routes.select': {
        const { route_id } = command.data;
        if (riding) refuse(DURING_RIDE);
        else if (route_id === this.current) this.publish();
        else if (route_id !== null && !this.find(route_id)) refuse("This route isn't there any more.");
        else this.select(route_id);
        return true;
      }
      case 'routes.add':
        this.add(command.data, riding, refuse);
        return true;
      case 'routes.set_biome': {
        const { route_id, biome } = command.data;
        if (!this.find(route_id)) refuse("This route isn't there any more.");
        else if (riding && route_id === this.current) refuse(DURING_RIDE);
        else {
          this.setBiome(route_id, biome);
          this.publish();
        }
        return true;
      }
      case 'routes.remove': {
        const { route_id } = command.data;
        if (this.find(route_id)?.info.source !== 'own') {
          refuse('Only routes you added yourself can be removed.');
        } else if (riding && route_id === this.current) {
          refuse(DURING_RIDE);
        } else {
          this.entries = this.entries.filter(({ info }) => info.id !== route_id);
          if (route_id === this.current) this.select(STANDARD[0]!);
          else this.publish();
        }
        return true;
      }
      default:
        return false;
    }
  }

  private select(id: string | null): void {
    this.current = id;
    this.change(this.selected);
    if (this.selected) this.emit({ type: 'route.loaded', data: this.selected });
    this.publish();
  }

  /** The same road in another landscape: the rider stays where they are. */
  private setBiome(id: string, chosen: BiomeName | null): void {
    this.entries = this.entries.map((entry) => {
      if (entry.info.id !== id) return entry;
      const biome = chosen ?? entry.automatic;
      const info = { ...entry.info, biome, chosen_biome: chosen };
      return { ...entry, info, route: { ...entry.route, biome } };
    });
    if (id === this.current) this.emit({ type: 'route.loaded', data: this.selected! });
  }

  private add(file: AddedFile, riding: boolean, refuse: Refuse): void {
    const { file_name: fileName, content, biome } = file;
    try {
      const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
      const track = readGpx(new TextDecoder().decode(bytes), fileName.replace(/\.gpx$/i, ''));
      const same = this.entries.find(
        ({ info, route }) =>
          info.source === 'own' && JSON.stringify(route.points) === JSON.stringify(track.route.points),
      );
      const id = same?.info.id ?? `own:${++this.added}`;
      if (!same) this.entries.push(entry(id, 'own', track));
      if (biome && !(riding && id === this.current)) this.setBiome(id, biome);
      this.publish();
      this.emit({
        type: 'routes.added',
        data: { route_id: id, already_there: same !== undefined },
      });
    } catch (e) {
      if (!(e instanceof MockGpxError)) throw e;
      refuse(e.message);
    }
  }

  private find(id: string | null): Entry | undefined {
    return this.entries.find(({ info }) => info.id === id);
  }

  private publish(): void {
    this.emit({ type: 'routes.list', data: this.list() });
  }
}

function entry(id: string, source: RouteSource, { route, description }: MockTrack): Entry {
  const { name, total_distance_m, is_loop, biome = 'countryside', points } = route;
  const { climbM, steepestPct } = createProfile(route);
  const last = points.length - 1;
  return {
    route: { ...route, id, climbs: findClimbs(route) },
    automatic: biome,
    info: {
      ...{ id, name, description, source, total_distance_m, is_loop, biome, chosen_biome: null },
      climbing_m: climbM,
      steepest_pct: steepestPct,
      // To the nearest of points 10 m apart, which no profile shows.
      profile: Array.from(
        { length: PROFILE_POINTS },
        (_, i) => points[Math.round((i / (PROFILE_POINTS - 1)) * last)]!.elevation_m,
      ),
    },
  };
}
