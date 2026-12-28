import type { BiomeName } from '../../net/protocol';
import { alpine } from './alpine';
import type { Biome } from './biome';
import { coast } from './coast';
import { countryside } from './countryside';
import { outback } from './outback';

/**
 * Every kind of landscape there is. Another one needs a name in the protocol
 * (`BiomeName`, and `Biome` in `routes/gpx.py`), a folder beside these that
 * says what it consists of, and a line here.
 */
export const BIOMES: Record<BiomeName, Biome> = { countryside, alpine, outback, coast };
