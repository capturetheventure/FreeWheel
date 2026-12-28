import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  Group,
  Mesh,
  RGBAFormat,
  Vector3,
  type MeshStandardNodeMaterial,
} from 'three/webgpu';
import { emptySample, type Route } from '../../route/route';
import type { Biome } from '../biomes/biome';
import type { WorldTextures } from '../textures';
import { createAsphaltMaterial, createShoulderMaterial } from './material';
import { CELL, isChipped, packPlan, planRoad } from './plan';
import { DECK_VERGE, onDeck, type Deck } from '../roadside/decks';
import { roadEdge, roadHeight, vergeProfile } from './shape';

export { vergeHeight } from './shape';

/** Cross-sections per cell of the plan, and cells per mesh. */
const ROWS_PER_CELL = CELL / 2;
/** Every texture along the road repeats a whole number of times in one mesh. */
const CELLS_PER_CHUNK = 20;
/** Road drawn behind the start and past the finish of routes that aren't loops. */
const LEAD = 48;
/** One dash and one gap of the centre line. */
const DASH_PERIOD = 9;

/** Columns of the asphalt from the middle to the right, in shares of its width there. */
const COLUMNS = [0, 0.12, 0.3, 0.62, 0.96] as const;
/** Past the ragged edge the shader draws, so the mesh itself never ends in view. */
const BEYOND_EDGE = 0.07;

interface Strip {
  /** Distance from the centre line, positive to the right, and height above the route. */
  across: number;
  up: number;
}

/** Can be interrupted between any two stretches of road. */
export function* createRoad(route: Route, textures: WorldTextures, biome: Biome, treeline: number, damp: number, decks: readonly Deck[] = []) {
  const object = new Group();
  object.name = 'road';
  const style = biome.road;
  const { halfWidth } = style;
  const verge = vergeProfile(halfWidth);

  const start = route.isLoop ? 0 : -LEAD;
  const end = route.isLoop ? route.length : route.length + LEAD;
  const cells = Math.max(1, Math.round((end - start) / CELL));
  const rows = cells * ROWS_PER_CELL;
  const spacing = (end - start) / rows;
  // On a loop, fit a whole number of dashes so the line meets itself.
  const period = route.isLoop
    ? route.length / Math.max(1, Math.round(route.length / DASH_PERIOD))
    : DASH_PERIOD;

  const plan = packPlan(planRoad(cells, style));
  const table = new DataTexture(plan.data, plan.width, plan.height, RGBAFormat, FloatType);
  table.needsUpdate = true;
  let asphalt = createAsphaltMaterial(textures, table, period, style, damp);
  const shoulder = createShoulderMaterial(textures, biome, treeline);

  const dispose = () => {
    for (const child of object.children) (child as Mesh).geometry.dispose();
    asphalt.dispose();
    shoulder.dispose();
    table.dispose();
  };
  let complete = false;
  try {
    yield* lay();
    complete = true;
  } finally {
    if (!complete) dispose();
  }

  function* lay() {
    const rowsPerChunk = CELLS_PER_CHUNK * ROWS_PER_CELL;
    for (let row = 0; row < rows; row += rowsPerChunk) {
      yield;
      const inChunk = Math.min(rowsPerChunk, rows - row);
      /** Whether the road from one row to the next is new, or there from an earlier pass. */
      const isNew = Array.from({ length: inChunk }, (_, i) => !route.before(start + (row + i + 0.5) * spacing));
      if (!isNew.includes(true)) continue;
      const chunk = {
        route,
        from: start + row * spacing,
        rows: inChunk,
        isNew,
        spacing,
        firstCell: row / ROWS_PER_CELL,
        period,
        halfWidth,
      };
      object.add(
        createStrips(chunk, asphalt, [asphaltProfile]),
        createStrips(chunk, shoulder, [(d) => vergeAt(d, -1), (d) => vergeAt(d, 1)]),
      );
    }
  }

  /** The asphalt from left to right. */
  function asphaltProfile(distance: number): Strip[] {
    const side = (sign: 1 | -1): Strip[] => {
      const edge = roadEdge(distance, sign, halfWidth);
      return [...COLUMNS.map((share) => share * edge), edge + BEYOND_EDGE].map((out) => ({
        across: sign * out,
        up: roadHeight(route, distance, sign * out),
      }));
    };
    return [...side(-1).slice(1).reverse(), ...side(1)];
  }

  function vergeAt(distance: number, sign: 1 | -1): Strip[] {
    // The shoulder settles with the road, the bank below it doesn't.
    const settled = roadHeight(route, distance, sign * halfWidth) - roadHeight(route, 0, halfWidth);
    const bridged = decks.length > 0 && onDeck(decks, route.wrap(distance));
    const strips = verge.map(({ out, up }, i) => ({
      across: sign * (halfWidth + (bridged ? Math.min(out, DECK_VERGE) : out)),
      up: bridged && i === verge.length - 1 ? verge[i - 1]!.up + settled : up + (i < verge.length - 1 ? settled : 0),
    }));
    return sign < 0 ? strips.reverse() : strips;
  }

  return {
    object,
    /** Whether the road is coarse chip seal at a distance along the route. */
    isChipped(distance: number): boolean {
      // The way back shows the road of the way out, and every lap that of the first.
      const laid = route.before(distance)?.at ?? route.wrap(distance);
      return isChipped(Math.floor((laid - start) / (spacing * ROWS_PER_CELL)), style);
    },
    /** Wets or dries the road. */
    setDamp(next: number): void {
      if (next === damp) return;
      damp = next;
      const before = asphalt;
      asphalt = createAsphaltMaterial(textures, table, period, style, damp);
      for (const child of object.children as Mesh[]) {
        if (child.material === before) child.material = asphalt;
      }
      before.dispose();
    },
    dispose,
  };
}

interface Chunk {
  route: Route;
  from: number;
  rows: number;
  isNew: boolean[];
  spacing: number;
  firstCell: number;
  period: number;
  halfWidth: number;
}

/**
 * Bands along a stretch of road, one per profile. Vertices and texture
 * coordinates are relative to its first point, so a route tens of kilometres
 * long keeps millimetre precision.
 */
function createStrips(
  { route, from, rows, isNew, spacing, firstCell, period, halfWidth }: Chunk,
  material: MeshStandardNodeMaterial,
  profiles: ((distance: number) => Strip[])[],
): Mesh {
  const sample = emptySample();
  const origin = new Vector3();
  const position: number[] = [];
  const normal: number[] = [];
  const uvs: number[] = [];
  const right: number[] = [];
  const road: number[] = [];
  const index: number[] = [];
  const dashes = Math.floor(from / period);
  const slopeUp = new Vector3();

  for (const profile of profiles) {
    const first = position.length / 3;
    for (let row = 0; row <= rows; row++) {
      const distance = from + row * spacing;
      route.sample(distance, sample);
      if (row === 0) origin.set(sample.east, sample.elevation, -sample.north);
      const rightX = Math.cos(sample.heading);
      const rightZ = Math.sin(sample.heading);
      const strips = profile(distance);
      const before = profile(distance - spacing);
      const after = profile(distance + spacing);
      strips.forEach(({ across, up }, i) => {
        position.push(
          sample.east + rightX * across - origin.x,
          sample.elevation + up - origin.y,
          -sample.north + rightZ * across - origin.z,
        );
        // From the shape itself, not from the triangles, so meshes join without a crease.
        const a = strips[Math.max(i - 1, 0)]!;
        const b = strips[Math.min(i + 1, strips.length - 1)]!;
        const tiltAcross = (b.up - a.up) / (b.across - a.across);
        const tiltAlong = sample.gradient + (after[i]!.up - before[i]!.up) / (2 * spacing);
        slopeUp.set(
          -tiltAcross * rightX - tiltAlong * rightZ,
          1,
          -tiltAcross * rightZ + tiltAlong * rightX,
        ).normalize();
        normal.push(slopeUp.x, slopeUp.y, slopeUp.z);
        uvs.push(across, row * (CELL / ROWS_PER_CELL));
        right.push(rightX, rightZ);
        road.push(firstCell, distance / period - dashes, roadEdge(distance, across < 0 ? -1 : 1, halfWidth));
        if (isNew[row] && i < strips.length - 1) {
          const v = first + row * strips.length + i;
          index.push(v, v + 1, v + strips.length, v + 1, v + strips.length + 1, v + strips.length);
        }
      });
    }
  }

  const geometry = new BufferGeometry();
  const set = (name: string, values: number[], size: number) =>
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(values), size));
  set('position', position, 3);
  set('normal', normal, 3);
  set('uv', uvs, 2);
  set('right', right, 2);
  set('road', road, 3);
  geometry.setIndex(index);
  const mesh = new Mesh(geometry, material);
  mesh.position.copy(origin);
  mesh.receiveShadow = true;
  return mesh;
}
