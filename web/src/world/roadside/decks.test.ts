import { Color, Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { findMeetings } from '../../route/crossings';
import { asOneRoad } from '../../route/retrace';
import { createGround } from '../ground';
import { atOnce } from '../slices';
import { crossing, mountainPass, plainLap, switchback } from '../testRoutes';
import { addDeck, DECK_VERGE, onDeck, planDecks } from './decks';
import { planRoadside } from './plan';
import { ShapeBuilder } from './shapes';

it('are only where a road passes over another', () => {
  for (const route of [switchback(), mountainPass(), mountainPass('alpine'), plainLap('outback'), asOneRoad(crossing(2))]) {
    expect(atOnce(planDecks(route, createGround(route)))).toEqual([]);
  }
});

describe.each(['countryside', 'alpine', 'outback'] as const)('a bridge in the %s', (biome) => {
  const route = asOneRoad(crossing(7, biome));
  const ground = createGround(route);
  const plan = planRoadside(route, ground);
  const { first, at } = findMeetings(route)[0]!;

  it('reaches from bank to bank', () => {
    expect(plan.decks).toHaveLength(1);
    const [{ from, to }] = plan.decks as [{ from: number; to: number }];
    expect(from).toBeLessThan(at - 8);
    expect(to).toBeGreaterThan(at + 8);
    expect(to - from).toBeLessThan(50);
    for (const end of [from, to]) {
      const { east, north, elevation } = route.sample(end);
      expect(elevation - ground.height(east, -north)).toBeLessThan(1.5);
    }
  });

  it('has nothing standing on it but its parapets', () => {
    const { posts, signs, chevrons, decks } = plan;
    for (const thing of [...posts, ...signs, ...chevrons]) expect(onDeck(decks, thing.at)).toBe(false);
    for (const { from, to } of plan.rails) {
      for (let d = from; d <= to; d++) expect(onDeck(decks, d)).toBe(false);
    }
  });

  it('leaves room to ride under it, and nothing sticks out of the road on it', () => {
    const shapes = new ShapeBuilder(new Vector3());
    addDeck(shapes, route, ground, plan.decks[0]!, new Color());
    const position = shapes.build().getAttribute('position');
    const below = route.sample(first);
    const upper = route.sample(at);
    const { halfWidth } = ground.biome.road;
    for (let i = 0; i < position.count; i++) {
      const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
      expect(Number.isFinite(x + y + z)).toBe(true);
      const fromLower = Math.abs((x - below.east) * Math.cos(below.heading) + (z + below.north) * Math.sin(below.heading));
      if (fromLower < halfWidth + 1.5) expect(y).toBeGreaterThan(below.elevation + 4);
      const fromUpper = Math.abs((x - upper.east) * Math.cos(upper.heading) + (z + upper.north) * Math.sin(upper.heading));
      expect(fromUpper).toBeGreaterThan(halfWidth);
      expect(fromUpper).toBeLessThan(halfWidth + DECK_VERGE + 0.1);
    }
  });
});
