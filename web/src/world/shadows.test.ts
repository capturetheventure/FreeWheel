import { DirectionalLight, Vector3 } from 'three/webgpu';
import { float } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { sunDirection } from './atmosphere';
import { randomStream } from './noise';
import { SunShadows } from './shadows';

/** Half width and ground radius of each map, as in `LEVELS`. */
const MAPS = { near: [26, 44], middle: [115, 190], far: [900, 1450] } as const;

describe('shadow map footprints', () => {
  const forward = new Vector3(0.6, 0, -0.8);
  const rider = new Vector3(310, 240, -120);
  const aimed = (elevation: number) => {
    const toSun = sunDirection(elevation, 232);
    const shadows = new SunShadows(new DirectionalLight(), toSun, () => float(1) as never, { radius: 900, always: false });
    shadows.aim(rider, forward);
    return { toSun, shadows };
  };

  it.each([60, 36, 9])('hold every tree that shades the map, sun at %d degrees', (elevation) => {
    const { toSun, shadows } = aimed(elevation);
    const random = randomStream(5);
    const right = new Vector3().crossVectors(new Vector3(0, 1, 0), toSun).normalize();
    const up = new Vector3().crossVectors(toSun, right);

    for (const name of ['near', 'middle', 'far'] as const) {
      const [half, ground] = MAPS[name];
      const { centre, reach, touches } = shadows.footprint(name);
      let shaded = 0;
      for (let i = 0; i < 4000; i++) {
        const x = centre.x + (random() - 0.5) * ground * 3;
        const z = centre.z + (random() - 0.5) * ground * 3;
        const y = centre.y + (random() - 0.5) * 20;
        const height = 8 + random() * 14;
        // Where the shadow of a point on the stem falls on level ground.
        const above = height * random();
        const offset = new Vector3(x, y + above, z)
          .addScaledVector(toSun, -above / toSun.y)
          .sub(centre);
        const inside =
          Math.abs(offset.dot(right)) < half &&
          Math.abs(offset.dot(up)) < half &&
          Math.hypot(offset.x, offset.z) < ground;
        if (!inside) continue;
        shaded++;
        expect(touches(x, y, z, height, 3)).toBe(true);
        expect(Math.hypot(x - centre.x, z - centre.z)).toBeLessThan(reach);
      }
      expect(shaded).toBeGreaterThan(20);
    }
  });

  it('leaves out trees that cannot matter', () => {
    const { centre, touches } = aimed(36).shadows.footprint('near');
    expect(touches(centre.x + 120, centre.y, centre.z, 15, 3)).toBe(false);
    expect(touches(centre.x, centre.y, centre.z - 120, 15, 3)).toBe(false);
  });
});
