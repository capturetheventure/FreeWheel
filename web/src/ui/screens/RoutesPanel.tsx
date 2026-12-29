import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BiomeName, RouteInfo } from '../../net/protocol';
import { Button, Dialog } from '../components/controls';
import { ElevationProfile } from '../components/ElevationProfile';
import { bestLapOf } from '../efforts';
import { formatDistance, formatDuration, formatWhole } from '../format';
import { createProfile } from '../profile';
import {
  courseOf,
  fits,
  LANDSCAPES,
  NO_FILTER,
  pictureOf,
  pictureOfLand,
  SHORT_MIN,
  timeFor,
  type RouteFilter,
} from '../routes';
import { useActions, useModel } from '../useModel';

/** Over the whole window. The world behind it stays as it is until a route is chosen. */
export function RoutesPanel() {
  const model = useActions();
  const list = useModel((s) => s.routes);
  const online = useModel((s) => s.connection.state === 'connected');
  const problem = useModel((s) => s.notices.routes);
  const added = useModel((s) => s.addedRoute);
  const rider = useModel((s) => s.rider);
  const [filter, setFilter] = useState(NO_FILTER);
  const close = () => model.open(null);
  useEffect(() => {
    // The button that removed a route is gone with it.
    if (document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>('.route[aria-current=true]')?.focus();
  }, [list]);
  // What was just added has to be seen.
  useEffect(() => {
    if (added) setFilter(NO_FILTER);
  }, [added]);
  if (!list) return null;
  const found = list.routes.filter((route) => fits(route, filter, rider));
  const all = Object.values(filter).every((value) => value === null || value === false);
  return (
    <Dialog class="gallery" title="Routes" onClose={close}>
      <header class="sheet-head">
        <h1>Routes</h1>
        <div class="gallery-actions">
          <AddRoute />
          <Button onPress={close} shortcut="Esc">
            Close
          </Button>
        </div>
      </header>
      <div class="gallery-body">
        <Filters filter={filter} onChange={setFilter} />
        {!online && (
          <p class="message message-bad">
            The bridge isn't connected. The route can be changed once it is back.
          </p>
        )}
        {problem && (
          <p class="message message-bad" role="alert">
            {problem}
          </p>
        )}
        <p class={added?.alreadyThere ? 'message' : 'spoken'} role="status">
          {added?.alreadyThere ? 'You already had this route.' : added ? 'Route added' : ''}
        </p>
        <ul class="routes">
          {found.map((route) => (
            <Entry
              key={route.id}
              route={route}
              current={route.id === list.selected}
              added={route.id === added?.id}
            />
          ))}
          {all && (
            <li>
              <Card
                id={null}
                current={list.selected === null}
                picture={pictureOfLand('countryside')}
                onChoose={() => model.chooseRoute(null)}
              >
                <span class="route-name">Free ride</span>
                <span class="route-about">No course. You set the gradient yourself.</span>
              </Card>
            </li>
          )}
        </ul>
        {found.length === 0 && (
          <div class="nothing">
            <p class="lead">
              {filter.own && !list.routes.some(({ source }) => source === 'own')
                ? 'You have added no route yet. FreeWheel can build a road from any GPX file: a planned route or a recorded ride.'
                : 'No route is like that.'}
            </p>
            <Button onPress={() => setFilter(NO_FILTER)}>Show all routes</Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Filters({
  filter,
  onChange,
}: {
  filter: RouteFilter;
  onChange: (filter: RouteFilter) => void;
}) {
  const set = (change: Partial<RouteFilter>) => onChange({ ...filter, ...change });
  return (
    <div class="filters" role="group" aria-label="Which routes to show">
      <Either
        choices={[['flat', 'Flat'], ['hilly', 'Hilly']]}
        value={filter.climbs}
        onChoose={(climbs) => set({ climbs })}
      />
      <Either
        choices={[['short', `Up to ${SHORT_MIN} min`], ['long', 'Longer']]}
        value={filter.length}
        onChoose={(length) => set({ length })}
      />
      <Either
        choices={Object.entries(LANDSCAPES) as [BiomeName, string][]}
        value={filter.land}
        onChoose={(land) => set({ land })}
      />
      <Either
        choices={[['own', 'Your own']]}
        value={filter.own ? 'own' : null}
        onChoose={(own) => set({ own: own !== null })}
      />
    </div>
  );
}

/** One of them, or none when the pressed one is pressed again. */
function Either<T extends string>({
  choices,
  value,
  onChoose,
}: {
  choices: [value: T, name: string][];
  value: T | null;
  onChoose: (value: T | null) => void;
}) {
  return (
    <div class="switch">
      {choices.map(([choice, name]) => (
        <Button
          key={choice}
          class={choice === value ? 'is-on' : ''}
          aria-pressed={choice === value}
          onPress={() => onChoose(choice === value ? null : choice)}
        >
          {name}
        </Button>
      ))}
    </div>
  );
}

/** Its landscape is chosen like that of the others, once it is there. */
function AddRoute() {
  const model = useActions();
  const online = useModel((s) => s.connection.state === 'connected');
  const adding = useModel((s) => s.addingRoute);
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button disabled={!online || adding} onPress={() => input.current?.click()}>
        {adding ? 'Adding…' : 'Add a GPX file'}
      </Button>
      <input
        ref={input}
        type="file"
        accept=".gpx,application/gpx+xml"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void model.addRoute(file);
          event.currentTarget.value = ''; // so that the same file can be tried again
        }}
      />
    </>
  );
}

/** Shows the landscape that was chosen, and all there are when pressed. */
function Landscape({
  of,
  value,
  disabled = false,
  onChoose,
}: {
  of: string;
  /** `null`: automatic. */
  value: BiomeName | null;
  disabled?: boolean;
  onChoose: (value: BiomeName | null) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const name = (biome: BiomeName | null) => (biome ? LANDSCAPES[biome] : 'Automatic');
  const label = `Landscape of ${of}`;
  if (!choosing) {
    return (
      <Button
        aria-label={`${label}: ${name(value)}`}
        disabled={disabled}
        onPress={() => setChoosing(true)}
      >
        Landscape: {name(value)}
      </Button>
    );
  }
  return (
    <div class="landscapes" role="group" aria-label={label}>
      {([null, ...Object.keys(LANDSCAPES)] as (BiomeName | null)[]).map((biome) => (
        <Button
          key={biome}
          class={biome === value ? 'is-on' : ''}
          aria-pressed={biome === value}
          autoFocus={biome === value}
          disabled={disabled}
          onPress={() => {
            setChoosing(false);
            if (biome !== value) onChoose(biome);
          }}
        >
          {name(biome)}
        </Button>
      ))}
    </div>
  );
}

function Entry({ route, current, added }: { route: RouteInfo; current: boolean; added: boolean }) {
  const model = useActions();
  const [more, setMore] = useState<'closed' | 'open' | 'removing'>(added ? 'open' : 'closed');
  const online = useModel((s) => s.connection.state === 'connected');
  const rider = useModel((s) => s.rider);
  const best = useModel((s) => bestLapOf(s.bestLaps, route.id, s.riders?.activeId));
  const course = courseOf(route);
  const profile = useMemo(() => createProfile(course), [course]);
  const time = useMemo(() => timeFor(course, rider), [course, rider]);
  return (
    <li>
      <Card
        id={route.id}
        current={current}
        marked={added}
        picture={pictureOf(route)}
        profile={<ElevationProfile profile={profile} position={null} />}
        onChoose={() => model.chooseRoute(route.id)}
      >
        <span class="route-name">{route.name}</span>
        <span class="route-figures">
          <Figure unit="km">{formatDistance(route.total_distance_m)}</Figure>
          <Figure unit="m up">{formatWhole(route.climbing_m)}</Figure>
          <Figure unit="% max">{route.steepest_pct.toFixed(1)}</Figure>
          {best !== null && (
            <Figure unit={route.is_loop ? 'best lap' : 'best time'}>{formatDuration(best)}</Figure>
          )}
        </span>
        <span class="route-about">
          {[time && `About ${time}`, LANDSCAPES[route.biome].toLowerCase(), route.is_loop ? 'a loop' : null, route.source === 'own' && 'your own file']
            .filter(Boolean)
            .join(', ')}
        </span>
      </Card>
      {more === 'closed' ? (
        <Button kind="quiet" class="route-more" aria-label={`More about ${route.name}`} onPress={() => setMore('open')}>
          More
        </Button>
      ) : more === 'removing' ? (
        <div class="route-foot" role="group" aria-label={`Remove ${route.name}`}>
          <p>Remove this route? Its file is deleted.</p>
          <Button key="no" autoFocus onPress={() => setMore('open')}>
            Keep it
          </Button>
          <Button
            key="yes"
            kind="danger"
            disabled={!online}
            onPress={() => {
              setMore('open');
              model.removeRoute(route.id);
            }}
          >
            Remove
          </Button>
        </div>
      ) : (
        <div class="route-foot">
          {route.description && <p>{route.description}</p>}
          <Button autoFocus={!added} disabled={!online} onPress={() => model.lookAround(route.id)}>
            Look around
          </Button>
          {route.chosen_biome !== undefined && (
            <Landscape
              of={route.name}
              value={route.chosen_biome}
              disabled={!online}
              onChoose={(biome) => model.setLandscape(route.id, biome)}
            />
          )}
          {route.source === 'own' && (
            <Button aria-label={`Remove ${route.name}`} onPress={() => setMore('removing')}>
              Remove
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** One of the things to ride. The current one has the focus when the panel opens. */
function Card({
  id,
  current,
  marked = false,
  picture,
  profile,
  onChoose,
  children,
}: {
  id: string | null;
  current: boolean;
  marked?: boolean;
  picture: string;
  profile?: ComponentChildren;
  onChoose: () => void;
  children: ComponentChildren;
}) {
  const element = useRef<HTMLButtonElement>(null);
  const online = useModel((s) => s.connection.state === 'connected');
  const chosen = useModel((s) => s.choosingRoute !== null && s.choosingRoute.id === id);
  const waiting = useModel((s) => s.choosingRoute !== null);
  const show = () => {
    element.current?.focus({ preventScroll: true });
    element.current?.scrollIntoView({ block: 'center' });
  };
  // Not in a layout effect: the dialog opens in one, and moves the focus.
  useEffect(() => {
    if (current) show();
  }, []);
  useEffect(() => {
    if (marked) show();
  }, [marked]);
  return (
    <button
      ref={element}
      type="button"
      class={`route ${chosen ? 'is-busy' : ''}`}
      aria-current={current}
      aria-busy={chosen}
      disabled={!online || (waiting && !chosen)}
      onClick={onChoose}
      onKeyDown={(event) => {
        if (event.repeat) event.preventDefault();
      }}
    >
      <span class="route-picture">
        {/* `loading` first: some browsers fetch as soon as there is a `src`. */}
        <img loading="lazy" decoding="async" src={picture} alt="" width="640" height="360" />
        {profile}
      </span>
      {children}
    </button>
  );
}

function Figure({ unit, children }: { unit: string; children: string }) {
  return (
    <span>
      {children} <span class="unit">{unit}</span>
    </span>
  );
}
