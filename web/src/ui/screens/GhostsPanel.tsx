import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { Button, Dialog } from '../components/controls';
import { BEST_GHOST, chosenGhost, ghostFigures, ghostName, ghostsFor, NO_GHOST } from '../ghost';
import { useActions, useModel } from '../useModel';

/** Which earlier ride on this route rides along. */
export function GhostsPanel() {
  const model = useActions();
  const ghosts = useModel((s) => s.ghosts);
  const route = useModel((s) => s.route);
  const profileId = useModel((s) => s.riders?.activeId);
  const choice = useModel((s) => s.rider.ghost);
  const close = () => model.open(null);
  const rides = ghostsFor(ghosts, route, profileId);
  const best = rides.find((ride) => ride.best);
  // A ride from another route counts as the best one here.
  const chosen = chosenGhost(choice, rides);
  const current = chosen === null ? NO_GHOST : chosen.ride_id === choice ? choice : BEST_GHOST;
  const isLoop = route?.is_loop ?? false;
  return (
    <Dialog class="sheet" title="Ghost" onClose={close}>
      <header class="sheet-head">
        <h1>Ghost</h1>
        <Button onPress={close} shortcut="Esc">
          Done
        </Button>
      </header>
      <div class="sheet-body">
        <p class="note">
          An earlier ride of yours on this route rides along, second by second as it was. When you
          pause, it waits.
        </p>
        <ul class="routes">
          <Card value={NO_GHOST} current={current}>
            <span class="route-name">None</span>
            <span class="route-about">You ride alone.</span>
          </Card>
          <Card value={BEST_GHOST} current={current}>
            <span class="route-name">Your best ride</span>
            <span class="route-about">
              {best?.lap_s != null
                ? `The one with the fastest ${isLoop ? 'first lap' : 'time'}. A faster one takes its place.`
                : `The one that got furthest, until you finish ${isLoop ? 'a lap' : 'the route'}.`}
            </span>
            {best && (
              <span class="route-figures">
                <span>{ghostFigures(best, isLoop)}</span>
                <span>{ghostName(best)}</span>
              </span>
            )}
          </Card>
        </ul>
        <section aria-label="A certain ride">
          <h2>A certain ride</h2>
          <ul class="routes">
            {rides.map((ride) => (
              <Card key={ride.ride_id} value={ride.ride_id} current={current}>
                <span class="route-name">{ghostName(ride)}</span>
                <span class="route-figures">
                  <span>{ghostFigures(ride, isLoop)}</span>
                </span>
              </Card>
            ))}
          </ul>
        </section>
      </div>
    </Dialog>
  );
}

/** As in the routes panel. The current one has the focus when the panel opens. */
function Card({
  value,
  current,
  children,
}: {
  value: string;
  current: string;
  children: ComponentChildren;
}) {
  const model = useActions();
  const element = useRef<HTMLButtonElement>(null);
  const online = useModel((s) => s.connection.state === 'connected');
  const isCurrent = value === current;
  // Not in a layout effect: the dialog opens in one, and moves the focus.
  useEffect(() => {
    if (!isCurrent) return;
    element.current?.focus({ preventScroll: true });
    element.current?.scrollIntoView({ block: 'center' });
  }, []);
  return (
    <li>
      <button
        ref={element}
        type="button"
        class="route"
        aria-current={isCurrent}
        disabled={!online}
        onClick={() => model.chooseGhost(value)}
        onKeyDown={(event) => {
          if (event.repeat) event.preventDefault();
        }}
      >
        {children}
      </button>
    </li>
  );
}
