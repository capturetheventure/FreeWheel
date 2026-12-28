/**
 * Gives a ride without a course somewhere to be. In a free ride (`--no-route`)
 * the bridge never sends a route, and before it is reachable it can't. This
 * wraps a source: if no route arrives shortly after starting, it loads a
 * stand-in loop and places the rider on it by `distance_m`. As soon as the
 * backend sends a route of its own, everything passes through untouched, until
 * it is restarted without one.
 *
 * The stand-in is scenery. `gradient_pct` stays the backend's, because that is
 * what the trainer simulates, even where the road looks steeper or flatter.
 * Screens recognise it by `STAND_IN_ROUTE_ID` and don't present it as a course.
 */
import { createDemoRoute } from '../route/demoRoute';
import { Route } from '../route/route';
import { PROTOCOL_VERSION, type ServerMessage } from './protocol';
import { SourceEvents, type TelemetrySource } from './source';

export const ROUTE_WAIT_MS = 1500;
export const STAND_IN_ROUTE_ID = 'stand-in';

export function withFreeRideWorld(source: TelemetrySource): TelemetrySource {
  const events = new SourceEvents();
  const data = { ...createDemoRoute(), id: STAND_IN_ROUTE_ID };
  const route = new Route(data);
  let mode: 'waiting' | 'stand-in' | 'backend' = 'waiting';
  let timer: ReturnType<typeof setTimeout> | undefined;

  source.onMessage((message) => {
    if (message.type === 'route.loaded') {
      clearTimeout(timer);
      mode = 'backend';
    }
    // A bridge that had a route and now sends no position has been restarted
    // without one.
    if (message.type === 'telemetry.state' && mode === 'backend') {
      if (message.data.route_position_m === null) loadStandIn();
    }
    if (message.type === 'telemetry.state' && mode === 'stand-in') {
      const route_position_m = route.wrap(message.data.distance_m);
      events.emit({ ...message, data: { ...message.data, route_position_m } });
    } else {
      events.emit(message);
    }
  });

  function loadStandIn(): void {
    mode = 'stand-in';
    const message: ServerMessage = {
      type: 'route.loaded',
      v: PROTOCOL_VERSION,
      ts: Math.round(performance.now()),
      data,
    };
    events.emit(message);
  }

  return {
    kind: source.kind,
    get status() {
      return source.status;
    },
    start() {
      // Runs from start, not from connecting: with no bridge at all there is
      // still a world to look at.
      clearTimeout(timer);
      if (mode === 'waiting') timer = setTimeout(loadStandIn, ROUTE_WAIT_MS);
      source.start();
    },
    stop() {
      clearTimeout(timer);
      source.stop();
    },
    send: (command) => source.send(command),
    onMessage: events.onMessage.bind(events),
    onStatus: (listener) => source.onStatus(listener),
  };
}
