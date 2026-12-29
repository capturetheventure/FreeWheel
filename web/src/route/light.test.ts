import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { LOOKS } from '../world/look/looks';
import { LIGHT, lightOf } from './light';

it('knows the light of every route it ships, in the land it is made for', () => {
  const folder = new URL('../../../routes/data/', import.meta.url);
  const shipped = readdirSync(folder)
    .filter((name) => name.endsWith('.gpx'))
    .map((name) => {
      const land = />(\w+)<\/(?:\w+:)?biome>/.exec(readFileSync(new URL(name, folder), 'utf8'));
      return `${land?.[1] ?? 'countryside'}/${name.replace('.gpx', '')}`;
    });
  const known = Object.entries(LIGHT).flatMap(([land, lights]) => Object.keys(lights).map((id) => `${land}/${id}`));
  expect(known.sort()).toEqual(shipped.sort());
  for (const look of Object.values(LIGHT).flatMap(Object.values)) expect(LOOKS).toHaveProperty(look as string);
});

it('goes by the route and its land, and has an afternoon for all others', () => {
  expect(lightOf({ id: 'ember-dome', biome: 'outback' })).toBe('golden');
  expect(lightOf({ id: 'heather-hills' })).toBe('golden'); // a bridge that doesn't say: countryside
  // Put into another land by the rider, it has that land's picture.
  expect(lightOf({ id: 'ember-dome', biome: 'coast' })).toBe('day');
  for (const id of ['own:sunday-1f0c44ab', 'stand-in', 'toString']) expect(lightOf({ id })).toBe('day');
  expect(lightOf(null)).toBe('day');
});
