import { createDemoRoute } from '../route/demoRoute';
import { expect, it } from 'vitest';
import { MockRide } from './mockRide';
import { MockTrainer } from './mockTrainer';

it('shifts through all gears and stops at the ends', () => {
  const trainer = new MockTrainer();
  expect(trainer.takeChange(true)).toMatchObject({ gear: 12, gear_ratio: 2.4, mode: 'sim' });
  expect(trainer.takeChange(true)).toBeNull();
  for (let i = 0; i < 30; i++) trainer.shift(1, true);
  expect(trainer.takeChange(true)).toMatchObject({ gear: 24, gear_ratio: 5.49 });
  trainer.shift(1, true);
  expect(trainer.takeChange(true)).toBeNull();
  trainer.shift(-30, true);
  expect(trainer.takeChange(true)).toMatchObject({ gear: 1 });
  trainer.startRide();
  expect(trainer.takeChange(true)).toMatchObject({ gear: 12 });
});

it('takes a moment to accept a target, and limits it', () => {
  const trainer = new MockTrainer();
  trainer.hold(900);
  expect(trainer.snapshot(true).mode).toBe('sim');
  trainer.step(1);
  expect(trainer.snapshot(true)).toMatchObject({
    mode: 'erg',
    erg_watts: 900,
    erg_applied_watts: 600,
  });
  trainer.shift(-1, true);
  trainer.step(1);
  expect(trainer.snapshot(true)).toMatchObject({ erg_watts: 595, gear: 12 });
  expect(trainer.shift(1, false)).toBe(false);
  trainer.followRoad();
  expect(trainer.target).toBeNull();
});

it('a bigger gear turns more slowly and moves the rider no less', () => {
  const cadenceIn = (gearFactor: number) => {
    const ride = new MockRide(createDemoRoute());
    ride.gearFactor = gearFactor;
    for (let i = 0; i < 400; i++) ride.step(0.05);
    const { cadence_rpm, speed_mps } = ride.telemetry(0);
    return { cadence_rpm, speed_mps };
  };
  const [easy, neutral, hard] = [cadenceIn(0.6), cadenceIn(1), cadenceIn(1.6)] as const;
  expect(easy.cadence_rpm).toBeGreaterThan(neutral.cadence_rpm + 5);
  expect(hard.cadence_rpm).toBeLessThan(neutral.cadence_rpm - 5);
  expect(hard.speed_mps).toBe(neutral.speed_mps);
});
