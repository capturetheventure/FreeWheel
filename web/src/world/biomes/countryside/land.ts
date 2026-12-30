import type { Ground } from '../../ground';
import { cropAt, farmland, fieldEdge, woodland } from '../../landcover';
import { clamp, fbm, ridged, smoothstep } from '../../noise';
import type { Route } from '../../../route/route';
import type { Land } from '../biome';

export function countrysideLand(_: Route, lowest: number, highest: number): Land {
  // A flat route gets gentle country, a mountain route gets mountains.
  const relief = highest - lowest;
  const hillHeight = clamp(50 + 1.3 * relief, 55, 380);
  const mountainHeight = clamp(120 + 5 * relief, 160, 1300);
  // On a flat route even low swells would put the road into cuttings.
  const rough = 0.12 + 0.88 * smoothstep(12, 70, relief);
  // Up a hill, a road runs along its side: a bank above, a meadow falling away below. Not on a plain.
  const lean = smoothstep(35, 110, relief);
  return {
    treeline: Infinity,
    cut: 0.62,
    ease: [0.3 * lean, 0.3 * lean],
    ...(lean > 0 && {
      hillside: (uphill: number) =>
        uphill > 0
          ? 15 * lean * (1 - Math.exp((-0.2 * uphill) / 15))
          : -20 * lean * (1 - Math.exp((0.23 * uphill) / 20)),
    }),
    detail: {},
    height(x, z, base, away) {
      const wild = 0.05 + (0.95 * away) / (away + 600);
      const hills = (fbm(x / 950, z / 950, 5) + 0.14) * hillHeight * wild * rough;
      const swells = fbm(x / 130 + 40, z / 130, 3) * (4 + 6 * smoothstep(30, 300, away)) * rough;
      const far = smoothstep(1700, 6500, away);
      const mountains = far === 0 ? 0 : far * mountainHeight * ridged(x / 4300 + 3, z / 4300, 6);
      return base + hills + swells + mountains;
    },
    wood: (x, z, _, flatness) => woodland(x, z, flatness),
    farm: farmland,
    scree: () => 0,
  };
}

/** Open grass that nobody mows or ploughs. */
export function onPasture(ground: Ground, x: number, y: number, z: number, flatness: number): boolean {
  const wood = ground.wood(x, z, y, flatness);
  if (wood > 0.25) return false;
  return ground.farm(x, z, flatness, wood) < 0.2 || (cropAt(x, z) === 'pasture' && fieldEdge(x, z) > 1.5);
}
