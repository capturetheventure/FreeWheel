import { Vector3 } from 'three/webgpu';
import type { Atmosphere } from './biomes/biome';

/**
 * Clear air in numbers: how sunlight is scattered and absorbed on its way
 * through it. The sky shader and the sun's colour both use these, so a low sun
 * turns orange in the sky and on the road alike. Units are metres.
 */
export const AIR = {
  planetRadius: 6_371_000,
  top: 60_000,
  rayleigh: [5.802e-6, 13.558e-6, 33.1e-6],
  rayleighHeight: 8000,
  /** Share of what haze scatters that it also absorbs. How much there is, is up to the biome. */
  mieAbsorption: 0.117,
  mieHeight: 1200,
  mieForward: 0.78,
  ozone: [0.65e-6, 1.881e-6, 0.085e-6],
  ozoneHeight: 25_000,
  ozoneWidth: 15_000,
} as const;

/** Unit vector towards the sun. Bearing is clockwise from north, in degrees. */
export function sunDirection(elevationDeg: number, bearingDeg: number): Vector3 {
  const elevation = (elevationDeg * Math.PI) / 180;
  const bearing = (bearingDeg * Math.PI) / 180;
  return new Vector3(
    Math.sin(bearing) * Math.cos(elevation),
    Math.sin(elevation),
    -Math.cos(bearing) * Math.cos(elevation),
  );
}

/** Fraction of red, green and blue sunlight that reaches the ground. */
export function sunTransmittance(
  elevationDeg: number,
  { mie: haze, eye }: Pick<Atmosphere, 'mie' | 'eye'>,
): [number, number, number] {
  const sin = Math.sin((elevationDeg * Math.PI) / 180);
  const r = AIR.planetRadius + eye;
  const topRadius = AIR.planetRadius + AIR.top;
  const length = -r * sin + Math.sqrt(topRadius ** 2 - r ** 2 * (1 - sin ** 2));
  const steps = 200;
  const ds = length / steps;
  const depth = [0, 0, 0];
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * ds;
    const h = Math.sqrt(r * r + t * t + 2 * r * t * sin) - AIR.planetRadius;
    const rayleigh = Math.exp(-h / AIR.rayleighHeight);
    const mie = Math.exp(-h / AIR.mieHeight);
    const ozone = Math.max(0, 1 - Math.abs(h - AIR.ozoneHeight) / AIR.ozoneWidth);
    for (let c = 0; c < 3; c++) {
      depth[c]! +=
        ds *
        (AIR.rayleigh[c]! * rayleigh +
          haze * (1 + AIR.mieAbsorption) * mie +
          AIR.ozone[c]! * ozone);
    }
  }
  return depth.map((d) => Math.exp(-d)) as [number, number, number];
}
