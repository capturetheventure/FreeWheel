import { Vector3, type Color } from 'three/webgpu';
import { emptySample, type Route } from '../../route/route';
import { ROAD_CLEARANCE } from '../dimensions';
import type { Ground } from '../ground';
import { SURFACE, type ShapeBuilder } from './shapes';

/**
 * Where a road passes over another, the ground belongs to the lower one. The
 * upper one gets what holds it up: a wall down to the ground at its edge, or a
 * plain bridge where there is nothing under it at all.
 */

/** Along the route. */
export interface Deck {
  from: number;
  to: number;
}

/** Beyond the asphalt: how wide the deck is. The verge is as narrow there. */
export const DECK_VERGE = 0.95;
/** Places along the route where it is looked for; no road is narrower than two of them. */
const STEP = 6;
const FINE = 1.5;
/** Ground lower than this below the road doesn't carry it. */
const HOLLOW = 0.9;
/** With this much room under it, it is a bridge. */
const OPEN = 2.4;
const THICK = 0.75;
const PARAPET = { height: 0.85, width: 0.32 };
const FROM_BELOW = 0.4;

/** How far down the ground is under the middle of the road and its edges. */
function createProbe(route: Route, ground: Ground) {
  const { halfWidth } = ground.biome.road;
  const sample = emptySample();
  return (at: number) => {
    route.sample(at, sample);
    const { east, north, elevation, heading } = sample;
    const [rightX, rightZ] = [Math.cos(heading), Math.sin(heading)];
    const place = (across: number) => ({ x: east + rightX * across, z: -north + rightZ * across });
    const drop = (across: number) => {
      const { x, z } = place(across);
      return elevation - ROAD_CLEARANCE - ground.height(x, z);
    };
    const edge = halfWidth + DECK_VERGE;
    return { elevation, place, left: drop(-edge), middle: drop(0), right: drop(edge) };
  };
}

/** Every stretch of a route that hangs over lower ground. Can be interrupted. */
export function* planDecks(route: Route, ground: Ground): Generator<void, Deck[]> {
  const probe = createProbe(route, ground);
  const hollow = (at: number) => {
    const { left, middle, right } = probe(at);
    return Math.max(left, middle, right) > HOLLOW;
  };
  const decks: Deck[] = [];
  for (let i = 0; i * STEP <= route.length; i++) {
    if (i % 20 === 0) yield;
    const at = i * STEP;
    if (route.before(at) || !hollow(at)) continue;
    const last = decks.at(-1);
    if (last && at - last.to <= 2 * STEP) last.to = at;
    else decks.push({ from: at, to: at });
  }
  for (const deck of decks) {
    yield;
    // To where the ground is there again.
    while (deck.from > 0 && hollow(deck.from)) deck.from = Math.max(deck.from - FINE, 0);
    while (deck.to < route.length && hollow(deck.to)) deck.to = Math.min(deck.to + FINE, route.length);
  }
  return decks;
}

export function addDeck(shapes: ShapeBuilder, route: Route, ground: Ground, { from, to }: Deck, color: Color): void {
  const probe = createProbe(route, ground);
  const edge = ground.biome.road.halfWidth + DECK_VERGE;
  const count = Math.max(1, Math.round((to - from) / FINE));
  const frames = Array.from({ length: count + 1 }, (_, i) => {
    const { elevation, place, left, middle, right } = probe(from + ((to - from) * i) / count);
    const open = Math.min(left, middle, right) > OPEN;
    const at = (across: number) => new Vector3(place(across).x, elevation, place(across).z);
    const side = (sign: 1 | -1, drop: number) => {
      const down = open ? THICK : Math.max(drop, 0) + FROM_BELOW;
      const at = (out: number, up: number) => {
        const { x, z } = place(sign * out);
        return new Vector3(x, elevation + up, z);
      };
      return {
        foot: at(edge, -ROAD_CLEARANCE - down),
        top: at(edge, PARAPET.height),
        inner: at(edge - PARAPET.width, PARAPET.height),
        base: at(edge - PARAPET.width, -ROAD_CLEARANCE),
        ground: at(edge, -ROAD_CLEARANCE - Math.max(drop, 0) - FROM_BELOW),
      };
    };
    return { open, middle: at(0), left: side(-1, left), right: side(1, right) };
  });

  // Places are the world's own.
  shapes.stand(0, 0, 0, 0);
  const [normal, u, v] = [new Vector3(), new Vector3(), new Vector3()];
  /** Seen from the side that `towards` points to. */
  const face = (points: Vector3[], towards: Vector3) => {
    normal.crossVectors(u.subVectors(points[1]!, points[0]!), v.subVectors(points[2]!, points[0]!));
    const turned = normal.dot(towards) < 0 ? [...points].reverse() : points;
    shapes.face(turned.map((p) => p.toArray()), color, SURFACE.plaster);
  };
  const up = new Vector3(0, 1, 0);
  const down = new Vector3(0, -1, 0);
  const sides = ['left', 'right'] as const;
  for (let i = 0; i < count; i++) {
    const [a, b] = [frames[i]!, frames[i + 1]!];
    const across = new Vector3().subVectors(a.right.top, a.left.top);
    const back = new Vector3().subVectors(a.middle, b.middle);
    for (const side of sides) {
      const [c, d] = [a[side], b[side]];
      const out = side === 'right' ? across : across.clone().negate();
      face([c.foot, d.foot, d.top, c.top], out);
      face([c.top, d.top, d.inner, c.inner], up);
      face([c.inner, d.inner, d.base, c.base], out.clone().negate());
    }
    if (a.open && b.open) face([a.left.foot, b.left.foot, b.right.foot, a.right.foot], down);
    if (a.open === b.open) continue;
    // Where the bridge comes to the bank, its abutment.
    const [inside, out] = a.open ? [a, back] : [b, back.clone().negate()];
    face([inside.left.foot, inside.right.foot, inside.right.ground, inside.left.ground], out);
  }
  // The parapets end squarely.
  for (const [frame, other] of [[frames[0]!, frames[1]!], [frames[count]!, frames[count - 1]!]] as const) {
    const out = new Vector3().subVectors(frame.middle, other.middle);
    for (const side of sides) face([frame[side].foot, frame[side].top, frame[side].inner, frame[side].base], out);
  }
}

/** Whether a place along the route is on a deck. */
export const onDeck = (decks: readonly Deck[], at: number): boolean =>
  decks.some(({ from, to }) => at >= from && at <= to);
