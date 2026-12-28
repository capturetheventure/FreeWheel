import { Vector3 } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createDemoRoute } from '../../route/demoRoute';
import { Route } from '../../route/route';
import { createGround } from '../ground';
import { woodland } from '../landcover';
import { leafSpots, meadowSpots, Spots, type Spot } from './spots';

const route = new Route(createDemoRoute());
const ground = createGround(route);
const name = ({ x, z }: Spot) => `${x},${z}`;

describe('places where something lives', () => {
  it('are the same however the rider gets there', () => {
    const create = () => new Spots(5, 30, (x, z, random) => ({ x, y: 0, z, seed: random(3) }));
    const wandering = create();
    for (let x = 0; x < 200; x += 7) wandering.around(new Vector3(x, 0, 0));
    const back = wandering.around(new Vector3(2, 0, 2))!;
    expect(back.length).toBeGreaterThan(100);
    expect(back).toEqual(create().around(new Vector3(2, 0, 2)));
  });

  it('are listed again only after moving on', () => {
    const spots = new Spots(5, 30, () => null);
    expect(spots.around(new Vector3(1, 0, 1))).toEqual([]);
    expect(spots.around(new Vector3(4, 0, 1))).toBeNull();
    expect(spots.around(new Vector3(6, 0, 1))).toEqual([]);
  });

  it('suit their inhabitants all along the route', () => {
    const leaves = leafSpots(ground, []);
    const meadow = meadowSpots(ground);
    const seen = { leaves: new Set<string>(), meadow: new Set<string>() };
    for (let d = 0; d < route.length; d += 40) {
      const { east, north } = route.sample(d);
      const at = new Vector3(east, 0, -north);
      for (const spot of leaves.around(at) ?? []) {
        expect(woodland(spot.x, spot.z, 1)).toBeGreaterThan(0.5);
        seen.leaves.add(name(spot));
      }
      for (const spot of meadow.around(at) ?? []) {
        expect(ground.roadDistance(spot.x, spot.z)).toBeGreaterThanOrEqual(5);
        seen.meadow.add(name(spot));
      }
    }
    expect(seen.leaves.size).toBeGreaterThan(50);
    expect(seen.meadow.size).toBeGreaterThan(50);
  });
});
