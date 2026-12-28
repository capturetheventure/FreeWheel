import type { BiomeName, RouteLoaded } from './protocol';

const SPACING_M = 10;
const SMOOTHING_M = 50;
const MIN_LENGTH_M = 100;
const MAX_LENGTH_M = 300_000;
const LOOP_GAP_M = 50;
const ALPINE_FROM_M = 1500;
const ALPINE_RISE_M = 400;
/** WGS84: the equator's radius, and the eccentricity squared. */
const RADIUS_M = 6_378_137;
const E2 = 0.00669438;

export interface MockTrack {
  route: Omit<RouteLoaded, 'id'>;
  description: string | null;
}

/** The message is for the rider, in the bridge's words. */
export class MockGpxError extends Error {}

/**
 * Makes a road of a GPX file the way the bridge does, only less carefully: it
 * reads the shipped routes and tidy exports. What the bridge does about broken
 * files is in `routes/`.
 */
export function readGpx(text: string, fallbackName: string): MockTrack {
  if (!/<gpx[\s>]/.test(text) || !text.includes('</gpx>')) {
    throw new MockGpxError(
      "This isn't a GPX file, or it is damaged. Export the route again and choose GPX as the format.",
    );
  }
  const track = [...text.matchAll(/<(trkpt|rtept)\s([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g)].map((m) => ({
    lat: attribute(m[2]!, 'lat'),
    lon: attribute(m[2]!, 'lon'),
    elevation: Number(child(m[4] ?? '', 'ele') ?? 0),
  }));
  if (track.length < 2 || track.some((p) => !Number.isFinite(p.lat + p.lon + p.elevation))) {
    throw new MockGpxError(
      'There is no track in this file, only things like waypoints. Export it as a track or a route.',
    );
  }

  const origin = track[0]!;
  // Flat around the start, which is close enough for the size of a ride.
  const latitude = radians(origin.lat);
  const bulge = 1 - E2 * Math.sin(latitude) ** 2;
  const perRadianEast = (RADIUS_M / Math.sqrt(bulge)) * Math.cos(latitude);
  const perRadianNorth = (RADIUS_M * (1 - E2)) / bulge ** 1.5;
  const east = track.map((p) => radians(p.lon - origin.lon) * perRadianEast);
  const north = track.map((p) => radians(p.lat - origin.lat) * perRadianNorth);
  const elevation = track.map((p) => p.elevation);
  const gap = Math.hypot(east.at(-1)!, north.at(-1)!);
  let distance = along(east, north);
  const is_loop = gap <= LOOP_GAP_M && gap <= 0.1 * distance.at(-1)!;
  if (is_loop) {
    east.push(0);
    north.push(0);
    elevation.push(elevation[0]!);
    distance = along(east, north);
  }
  const total = distance.at(-1)!;
  if (total < MIN_LENGTH_M) {
    throw new MockGpxError('This track is too short to ride: it needs at least 100 m.');
  }
  if (total > MAX_LENGTH_M) {
    throw new MockGpxError(
      'This track is too long: 300 km are the most FreeWheel can build a road for. Split it into stages.',
    );
  }

  const count = Math.round(total / SPACING_M);
  const at = Array.from({ length: count + 1 }, (_, i) => (i / count) * total);
  const xs = resample(distance, east, at);
  const ys = resample(distance, north, at);
  const heights = smooth(resample(distance, elevation, at), total / count, is_loop);
  const heading = /<trk>([\s\S]*?)<trkseg/.exec(text)?.[1] ?? '';
  return {
    route: {
      name: child(heading, 'name') ?? fallbackName,
      total_distance_m: total,
      is_loop,
      biome: biome(heading, heights),
      points: at.map((distance_m, i) => ({
        distance_m,
        x_m: xs[i]!,
        y_m: ys[i]!,
        elevation_m: heights[i]!,
      })),
    },
    description: child(heading, 'desc') ?? null,
  };
}

/** As the file says, or else by its heights. The rule is the bridge's, see `routes/route.py`. */
function biome(heading: string, heights: number[]): BiomeName {
  const named = /<biome[^>]*>\s*(\w+)\s*<\/biome>/.exec(heading)?.[1];
  if (named === 'alpine' || named === 'countryside' || named === 'outback' || named === 'coast') return named;
  const highest = heights.reduce((a, b) => Math.max(a, b));
  const lowest = heights.reduce((a, b) => Math.min(a, b));
  return highest >= ALPINE_FROM_M && highest - lowest >= ALPINE_RISE_M ? 'alpine' : 'countryside';
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

const attribute = (text: string, name: string): number =>
  Number(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`).exec(text)?.[1]);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function child(text: string, name: string): string | undefined {
  const content = new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1];
  return content?.replace(/&(\w+);/g, (whole, entity) => ENTITIES[entity] ?? whole).trim();
}

function along(east: number[], north: number[]): number[] {
  let distance = 0;
  return east.map((x, i) => {
    if (i > 0) distance += Math.hypot(x - east[i - 1]!, north[i]! - north[i - 1]!);
    return distance;
  });
}

function resample(distance: number[], values: number[], at: number[]): number[] {
  let i = 0;
  return at.map((d) => {
    while (i < distance.length - 2 && distance[i + 1]! < d) i++;
    const span = distance[i + 1]! - distance[i]!;
    const t = span > 0 ? Math.min((d - distance[i]!) / span, 1) : 0;
    return values[i]! + (values[i + 1]! - values[i]!) * t;
  });
}

/** A triangular moving average, like the bridge's. */
function smooth(elevation: number[], step: number, loop: boolean): number[] {
  const last = elevation.length - 1;
  const value = (i: number): number => {
    if (loop) return elevation[((i % last) + last) % last]!;
    // Past an end, the slope that runs into it carries on.
    if (i < 0) return 2 * elevation[0]! - elevation[Math.min(-i, last)]!;
    if (i > last) return 2 * elevation[last]! - elevation[Math.max(2 * last - i, 0)]!;
    return elevation[i]!;
  };
  const reach = Math.round(SMOOTHING_M / step);
  return elevation.map((_, i) => {
    let sum = 0;
    let weights = 0;
    for (let k = -reach; k <= reach; k++) {
      const weight = 1 - Math.abs(k) / (reach + 1);
      sum += weight * value(i + k);
      weights += weight;
    }
    return sum / weights;
  });
}
