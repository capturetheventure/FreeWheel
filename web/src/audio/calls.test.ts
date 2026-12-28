import { expect, it } from 'vitest';
import { randomStream } from '../world/noise';
import { CALLERS, callOf, habitat, pauseUntilNext, type Habitat } from './calls';

const LANDSCAPES = ['countryside', 'alpine', 'outback', 'coast'] as const;
const LOOKS = ['morning', 'day', 'golden', 'neutral'] as const;

it('plans calls whose notes follow one another and can be heard', () => {
  const random = randomStream(1);
  for (const caller of CALLERS) {
    for (let i = 0; i < 200; i++) {
      const { voice, notes } = callOf(caller, random);
      let end = 0;
      for (const note of notes) {
        expect(note.at, caller).toBeGreaterThanOrEqual(end - 1e-9);
        end = note.at + note.lasts;
        expect((note.rise ?? 0) + (note.fall ?? 0), caller).toBeLessThanOrEqual(note.lasts);
        expect(note.level).toBeGreaterThan(0);
        expect(note.level).toBeLessThanOrEqual(1);
        for (const hz of [note.from, note.over ?? note.from, note.to]) {
          expect(hz, caller).toBeGreaterThan({ caw: 250, cry: 600 }[voice as string] ?? 1000);
          expect(hz).toBeLessThan(9000);
        }
      }
      expect(end, caller).toBeLessThan(voice === 'drone' ? 14 : 5);
    }
  }
});

it('never calls the same way twice', () => {
  const random = randomStream(2);
  for (const caller of CALLERS) {
    const calls = Array.from({ length: 50 }, () => JSON.stringify(callOf(caller, random)));
    expect(new Set(calls).size).toBe(50);
  }
});

it('leaves irregular pauses of about the length asked for', () => {
  const random = randomStream(3);
  const pauses = Array.from({ length: 5000 }, () => pauseUntilNext(20, random));
  const mean = pauses.reduce((a, b) => a + b) / pauses.length;
  expect(mean).toBeGreaterThan(17);
  expect(mean).toBeLessThan(22);
  expect(Math.min(...pauses)).toBeGreaterThan(5);
  expect(Math.max(...pauses)).toBeLessThan(60);
});

const perMinute = ({ callers }: Habitat) => callers.reduce((sum, { every }) => sum + 60 / every, 0);

it('is quieter in the evening, and always sparse', () => {
  for (const landscape of LANDSCAPES) {
    const evening = habitat(landscape, 'golden');
    for (const look of LOOKS) {
      const here = habitat(landscape, look);
      if (look !== 'golden') expect(evening.level).toBeLessThan(here.level);
      expect(perMinute(here)).toBeLessThan(13);
    }
  }
  expect(perMinute(habitat('alpine', 'day'))).toBeLessThan(3);
});

it('has almost nobody in the outback, and nobody near', () => {
  const [morning, day, evening] = (['morning', 'day', 'golden'] as const).map((look) => habitat('outback', look));
  expect(perMinute(day!)).toBeLessThan(perMinute(habitat('countryside', 'day')) / 2);
  for (const quieter of [morning!, evening!]) {
    expect(quieter.level).toBeLessThan(day!.level);
    expect(perMinute(quieter)).toBeLessThan(perMinute(day!));
  }
  // Insects are heard in the heat and after it, birds only from far off.
  const who = (habitat: Habitat) => habitat.callers.map(({ caller }) => caller);
  expect(who(day!)).toContain('cicada');
  expect(who(evening!)).toContain('cricket');
  expect(who(morning!)).not.toContain('cicada');
  for (const { caller, nearest } of [morning!, day!, evening!].flatMap(({ callers }) => callers)) {
    if (caller !== 'cicada' && caller !== 'cricket') expect(nearest, caller).toBeGreaterThanOrEqual(0.7);
  }
  // No bird of another landscape.
  const elsewhere = (['countryside', 'alpine'] as const).flatMap((landscape) =>
    LOOKS.flatMap((look) => who(habitat(landscape, look))));
  for (const caller of who(day!)) expect(elsewhere).not.toContain(caller);
});

it('has the sea on the coast, calmer in the evening, and little else', () => {
  const [morning, day, evening] = (['morning', 'day', 'golden'] as const).map((look) => habitat('coast', look));
  const loud = ({ level, surf }: Habitat) => level * surf!.level;
  for (const calmer of [morning!, evening!]) {
    expect(loud(calmer)).toBeLessThan(loud(day!));
    expect(calmer.surf!.every).toBeGreaterThan(day!.surf!.every);
  }
  const perHour = (habitat: Habitat, who: string) =>
    habitat.callers.filter(({ caller }) => caller === who).reduce((sum, { every }) => sum + 3600 / every, 0);
  expect(perHour(evening!, 'gull')).toBeLessThan(perHour(day!, 'gull') / 3);
  expect(perHour(evening!, 'cricket')).toBeGreaterThan(0);
  for (const here of [morning!, day!, evening!]) expect(perMinute(here)).toBeLessThan(3.5);
  for (const landscape of LANDSCAPES) if (landscape !== 'coast') expect(habitat(landscape, 'day').surf).toBeUndefined();
});
