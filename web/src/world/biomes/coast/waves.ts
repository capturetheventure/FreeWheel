import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping } from 'three/webgpu';
import { clamp, hash2, randomStream } from '../../noise';

const SIZE = 256;

/**
 * The sea's surface as a texture that repeats. Red and green: its slope, east and
 * south, from -1 to 1. Blue: its height. Alpha: foam that has begun to come apart,
 * bright threads round holes.
 */
export function createWaves(): DataTexture {
  const random = randomStream(5);
  const [height, slopeX, slopeZ] = [0, 1, 2].map(() => new Float32Array(SIZE * SIZE)) as [Float32Array, Float32Array, Float32Array];
  const [sines, cosines] = [new Float32Array(SIZE), new Float32Array(SIZE)];
  for (let i = 0; i < SIZE; i++) {
    sines[i] = Math.sin((i / SIZE) * 2 * Math.PI);
    cosines[i] = Math.cos((i / SIZE) * 2 * Math.PI);
  }
  // Waves of many lengths, most of them going roughly one way.
  for (let w = 0; w < 46; w++) {
    const number = 2 + 22 * random() ** 1.7;
    const turn = 0.5 + (random() + random() + random() - 1.5) * 1.5;
    const [kx, kz] = [Math.round(number * Math.cos(turn)), Math.round(number * Math.sin(turn))];
    const k = Math.hypot(kx, kz);
    if (k < 1) continue;
    const phase = Math.floor(random() * SIZE);
    const high = 1 / k ** 1.35;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        const a = (((i * kx + j * kz + phase) % SIZE) + SIZE) % SIZE;
        const at = j * SIZE + i;
        height[at]! += high * sines[a]!;
        slopeX[at]! += high * kx * cosines[a]!;
        slopeZ[at]! += high * kz * cosines[a]!;
      }
    }
  }
  const largest = (values: Float32Array) => values.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
  const steepest = Math.max(largest(slopeX), largest(slopeZ));
  const highest = largest(height);
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const at = j * SIZE + i;
      data[at * 4] = 127.5 + 127.5 * (slopeX[at]! / steepest);
      data[at * 4 + 1] = 127.5 + 127.5 * (slopeZ[at]! / steepest);
      data[at * 4 + 2] = 127.5 + 127.5 * (height[at]! / highest);
      const threads = Math.max(rim(i / SIZE, j / SIZE, 9, 1), 0.8 * rim(i / SIZE, j / SIZE, 21, 2));
      data[at * 4 + 3] = 255 * clamp(threads, 0, 1);
    }
  }
  const texture = new DataTexture(data, SIZE, SIZE);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** 1 halfway between two of the points strewn over the square, 0 near one. */
function rim(u: number, v: number, cells: number, salt: number): number {
  const [x, y] = [u * cells, v * cells];
  const [i, j] = [Math.floor(x), Math.floor(y)];
  let [first, second] = [9, 9];
  for (let b = -1; b <= 1; b++) {
    for (let a = -1; a <= 1; a++) {
      const [ci, cj] = [(i + a + cells) % cells, (j + b + cells) % cells];
      const d = Math.hypot(i + a + hash2(ci, cj, 800 + salt) - x, j + b + hash2(ci, cj, 810 + salt) - y);
      if (d < first) [first, second] = [d, first];
      else if (d < second) second = d;
    }
  }
  return 1 - clamp((second - first) / 0.42, 0, 1);
}
