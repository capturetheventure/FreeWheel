import type { Route } from '../../../route/route';
import { fbm, mix, noise2, smoothstep } from '../../noise';
import type { Land } from '../biome';
import { placeBands, placeMassifs, Scree, SCREE, Surroundings, type Massif } from './massifs';

/** The land begins to climb this far from the walls. */
const REACH = 1000;
/** And has climbed this much at their foot. */
const CLIMB = 235;

export interface AlpineLand extends Land {
  /** Below their walls lies scree, then come the bands of cliffs, then meadows and woods. */
  massifs: readonly Massif[];
  bands: readonly Massif[];
}

/**
 * High limestone country: a wooded valley that the road climbs out of, closed
 * by walls of rock, with slopes that get steeper and steeper up to their feet.
 */
export function alpineLand(route: Route, lowest: number, highest: number): AlpineLand {
  const relief = Math.max(highest - lowest, 300);
  const treeline = Math.min(lowest + 0.84 * relief, 2100);
  const massifs = placeMassifs(route);
  const surroundings = new Surroundings(massifs, REACH);
  const loose = new Scree(massifs);
  const bands = placeBands(route, massifs);
  const steps = new Surroundings(bands, 60);
  /** Bare rock on the cliffs, some rubble at their feet. */
  const bare = (x: number, z: number, away: number) => (away < 60 ? 0 : smoothstep(-26, -4, steps.inside(x, z)));
  const inside = (x: number, z: number, away: number) => (away < 60 ? -Infinity : surroundings.inside(x, z));

  return {
    massifs,
    bands,
    treeline,
    cut: 0.76,
    ease: [0.92, 0.85],
    // Down to 8 m where scree and cliff bands are.
    detail: { 2048: 2300, 1024: 1300, 512: 700 },
    hillside(uphill) {
      // Rises to a shoulder, falls into a valley.
      return uphill > 0
        ? 170 * (1 - Math.exp((-0.42 * uphill) / 170))
        : -210 * (1 - Math.exp((0.52 * uphill) / 210));
    },
    height(x, z, base, away) {
      const wild = 0.04 + (0.96 * away) / (away + 700);
      // The higher the land, the less it wants to be hills: that is what the rock is for.
      const hills = fbm(x / 1100, z / 1100, 4) * 210 * wild;
      const swells = fbm(x / 130 + 40, z / 130, 3) * (3.5 + 6 * smoothstep(30, 300, away));
      const far = 90 * smoothstep(1200, 5000, away);
      const land = base + hills + swells + far;
      if (away < 60) return land;
      const rock = surroundings.inside(x, z);
      if (rock === -Infinity) return land;
      // Steeper and steeper up to the scree.
      const climb = CLIMB * Math.min(1 + rock / REACH, 1) ** 1.5 * smoothstep(60, 420, away);
      return land + climb + loose.height(x, z, rock);
    },
    wood(x, z, y, flatness, away) {
      if (y > treeline + 40 || flatness < 0.66) return 0;
      const wood = woodAt(x, z, y - treeline, away);
      return wood === 0 ? 0 : wood * (1 - bare(x, z, away)) * (1 - smoothstep(0.2, 0.6, screeAt(x, z, y - treeline, inside(x, z, away), loose)));
    },
    farm: () => 0,
    scree: (x, z, y, away) => Math.max(screeAt(x, z, y - treeline, inside(x, z, away), loose), bare(x, z, away)),
  };
}

/** `above` is the height over the tree line. */
function woodAt(x: number, z: number, above: number, away: number): number {
  const broad = fbm(x / 520 + 11.3, z / 520 - 4.1, 2);
  const detail = fbm(x / 90 - 7.7, z / 90 + 2.9, 2);
  // Closed forest low down, then only groups of trees. Pastures are where the road is.
  // Below the walls, where nobody mows, the forest closes again.
  const ragged = above + 130 * noise2(x / 140 + 3, z / 140) + 60 * noise2(x / 46, z / 46 + 8);
  const wild = 0.75 * smoothstep(110, 300, away) * (1 - smoothstep(-70, 40, ragged));
  const room = mix(-0.5, 0.24, smoothstep(-400, -40, above)) + 0.2 * (1 - smoothstep(30, 150, away)) - wild;
  return smoothstep(0.02, 0.12, broad + detail * 0.42 - room);
}

/** Loose stones instead of turf, 0 to 1. */
function screeAt(x: number, z: number, above: number, inside: number, loose: Scree): number {
  const patches = fbm(x / 85 + 2.2, z / 85 - 6.1, 3);
  // Tongues of stones between tongues of green.
  const tongues = noise2(x / 62 + 9, z / 62);
  // Wherever stones lie more than a few metres deep, and always at the foot of the walls.
  const deep = inside < -SCREE ? 0 : loose.height(x, z, inside);
  const fan = Math.max(smoothstep(2, 13, deep + (patches * 9 + tongues * 8) * smoothstep(0, 9, deep)), smoothstep(-70, -20, inside + patches * 40));
  const high = smoothstep(0.7, 0.86, patches + 0.5 * smoothstep(60, 520, above));
  return Math.max(fan, high);
}
