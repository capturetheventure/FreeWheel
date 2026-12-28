import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping } from 'three/webgpu';
import { clamp, hash2, mix } from '../../noise';

const SIZE = 256;
/** Metres after which it repeats, on the ground. */
export const CANOPY_METRES = 29;

/**
 * Low growth seen from above, crown beside crown, as a texture that repeats. Red
 * and green: slope, east and south. Blue: height, 0 in the gaps between crowns.
 * Alpha: a number for each crown, for its colour. The ground wears it between the
 * bushes that are drawn, so heath is closed from wherever it is looked at.
 */
export function createCanopy(): DataTexture {
  const height = new Float32Array(SIZE * SIZE);
  const tone = new Float32Array(SIZE * SIZE);
  const found = { height: 0, tone: 0 };
  const [large, small, sprigs] = [strew(15, 1), strew(34, 2), strew(71, 3)];
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const at = j * SIZE + i;
      // Sprigs, which stick out of the crowns on all sides.
      crown(sprigs, 71, i / SIZE, j / SIZE, found);
      const [sprig, aside] = [found.height, (found.tone - 0.5) * 0.02];
      const [u, v] = [i / SIZE + aside * sprig, j / SIZE - aside * (1 - sprig)];
      crown(large, 15, u, v, found);
      let [high, own] = [found.height, found.tone];
      // Smaller crowns fill what the large ones leave.
      crown(small, 34, u, v, found);
      if (found.height * 0.7 > high) [high, own] = [found.height * 0.7, found.tone];
      height[at] = high * (0.62 + 0.38 * sprig);
      tone[at] = own;
    }
  }
  const data = new Uint8Array(SIZE * SIZE * 4);
  const h = (i: number, j: number) => height[((j + SIZE) % SIZE) * SIZE + ((i + SIZE) % SIZE)]!;
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const at = j * SIZE + i;
      data[at * 4] = 127.5 + 127.5 * clamp((h(i - 1, j) - h(i + 1, j)) * 1.6, -1, 1);
      data[at * 4 + 1] = 127.5 + 127.5 * clamp((h(i, j - 1) - h(i, j + 1)) * 1.6, -1, 1);
      data[at * 4 + 2] = 255 * clamp(height[at]!, 0, 1);
      data[at * 4 + 3] = 255 * tone[at]!;
    }
  }
  const texture = new DataTexture(data, SIZE, SIZE);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 2;
  texture.needsUpdate = true;
  return texture;
}

interface Dome {
  x: number;
  y: number;
  wide: number;
  tall: number;
  /** Where its lobes are. */
  lobes: number;
  tone: number;
}

/** One dome in each cell of the square. */
function strew(cells: number, salt: number): Dome[] {
  return Array.from({ length: cells * cells }, (_, k) => {
    const dice = (n: number) => hash2(k % cells, Math.floor(k / cells), 820 + n * 10 + salt);
    return { x: 0.15 + 0.7 * dice(0), y: 0.15 + 0.7 * dice(1), wide: mix(0.62, 0.95, dice(2)), lobes: 6 * dice(3), tall: mix(0.72, 1, dice(4)), tone: dice(5) };
  });
}

/** The highest of the domes at a place. */
function crown(domes: readonly Dome[], cells: number, u: number, v: number, out: { height: number; tone: number }): void {
  const [x, y] = [u * cells, v * cells];
  const [i, j] = [Math.floor(x), Math.floor(y)];
  out.height = out.tone = 0;
  for (let b = -1; b <= 1; b++) {
    for (let a = -1; a <= 1; a++) {
      const dome = domes[((j + b + cells) % cells) * cells + ((i + a + cells) % cells)]!;
      const dx = i + a + dome.x - x;
      const dy = j + b + dome.y - y;
      const d2 = (dx * dx + dy * dy) / (dome.wide * dome.wide);
      if (d2 > 1.3) continue;
      // Crowns are lobed, not round.
      const lobed = d2 / (1 + 0.13 * Math.sin(3 * Math.atan2(dy, dx) + dome.lobes)) ** 2;
      const height = lobed < 1 ? Math.sqrt(1 - lobed) * dome.tall : 0;
      if (height > out.height) {
        out.height = height;
        out.tone = dome.tone;
      }
    }
  }
}
