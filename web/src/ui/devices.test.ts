import { expect, it } from 'vitest';
import type { DiscoveredDevice, SensorDiscovered, TelemetryState, TrainerState } from '../net/protocol';
import {
  currentHolder,
  describeSignal,
  describeSlots,
  describeTrainer,
  firstChoice,
  glance,
  jobName,
  nothingChosen,
  offeredRoles,
} from './devices';

const device = (change: Partial<DiscoveredDevice>): DiscoveredDevice => ({
  id: 'a',
  name: 'A',
  kind: 'trainer',
  rssi: null,
  connected: change.state === 'connected',
  services: [],
  state: 'available',
  error: null,
  roles: [],
  active_roles: [],
  measures: [],
  quiet: false,
  note: null,
  ...change,
});
const sensors = (...devices: DiscoveredDevice[]): SensorDiscovered => ({
  scanning: false,
  remembered: true,
  devices,
});
const telemetry = { power_w: 212, cadence_rpm: 88, hr_bpm: null } as TelemetryState;
const trainer = device({ id: 't', name: 'KICKR', state: 'connected', active_roles: ['trainer'] });

it('says that a trainer alone also measures power and cadence', () => {
  const [first, power, cadence, heart] = describeSlots(sensors(trainer), telemetry);
  expect(first).toMatchObject({ who: 'KICKR', status: 'Connected', tone: 'good' });
  expect(power).toMatchObject({ who: 'Measured by the trainer', status: '212 W' });
  expect(cadence).toMatchObject({ status: '88 rpm' });
  expect(heart).toMatchObject({ who: 'None', status: '' });
});

it('shows a problem even while connected', () => {
  const lacking = device({
    state: 'connected',
    active_roles: ['power_meter'],
    error: { reason: 'unsupported', message: '' },
  });
  expect(describeSlots(sensors(lacking), telemetry)[1]).toMatchObject({
    status: "Can't do this job",
    tone: 'bad',
  });
});

it('names the device that would lose its role', () => {
  const pedals = device({ id: 'p' });
  expect(currentHolder([trainer, pedals], pedals, 'trainer')?.name).toBe('KICKR');
  expect(currentHolder([trainer, pedals], trainer, 'trainer')).toBeNull();
  expect(currentHolder([trainer, pedals], pedals, 'cadence')).toBeNull();
});

it('puts signal strength into words', () => {
  expect(describeSignal(null)).toBeNull();
  expect(describeSignal(-50)?.bars).toBe(3);
  expect(describeSignal(-90)?.label).toBe('Weak signal');
});

it('promises no figure that the trainer does not measure', () => {
  const vague = { ...trainer, measures: ['power' as const] };
  const [, power, cadence] = describeSlots(sensors(vague), telemetry);
  expect(power).toMatchObject({ who: 'Measured by the trainer' });
  expect(cadence).toMatchObject({ who: 'Not from this trainer', status: '' });

  const pedals = device({
    id: 'p',
    state: 'connected',
    active_roles: ['power_meter'],
    measures: ['cadence', 'power'],
  });
  expect(describeSlots(sensors(vague, pedals), telemetry)[2]).toMatchObject({
    who: 'Measured by the power meter',
    status: '88 rpm',
  });
});

it('says what a trainer can do, or why it does not', () => {
  const state = {
    ...{ controllable: true, control: 'granted', road: 'gradient', holds_power: true },
    problem: null,
  } as TrainerState;
  expect(describeTrainer(state)).toBe('You feel the hills. ERG and workouts work.');
  expect(describeTrainer({ ...state, road: 'none' })).toContain('neither hills nor gears');
  expect(describeTrainer({ ...state, road: 'level', holds_power: false })).toMatch(
    /roughly.*no ERG/,
  );
  const blocked = {
    ...state,
    ...{ controllable: false, control: 'blocked' as const, problem: 'Another app has it.' },
  };
  expect(describeTrainer(blocked)).toBe('Another app has it.');
  expect(describeSlots(sensors(trainer), telemetry, blocked)[0]?.status).toBe(
    'Not under control',
  );
});

it('notices a device that is connected and silent', () => {
  const silent = device({ state: 'connected', active_roles: ['heart_rate'], quiet: true });
  expect(describeSlots(sensors(silent), telemetry)[3]).toMatchObject({
    status: 'Sends nothing',
    tone: 'bad',
  });
});

it('helps with the first choice, and never chooses', () => {
  const found = device({ id: 'x', roles: ['trainer'] });
  expect(nothingChosen(null)).toBe(false); // not known yet
  expect(nothingChosen(sensors())).toBe(true);
  expect(firstChoice(sensors())).toBeNull();
  expect(firstChoice(sensors(found))).toContain('Start with your trainer');
  expect(firstChoice(sensors(found, { ...found, id: 'y' }))).toContain('2 trainers are near');
  expect(firstChoice(sensors(found, trainer))).toBeNull();
});

it('says at a glance whether a ride can start, or what is missing', () => {
  const heart = device({ id: 'h', state: 'connected', active_roles: ['heart_rate'] });
  const granted = { controllable: true, control: 'granted', problem: null } as TrainerState;
  const see = (found: SensorDiscovered | null, hr: number | null = null, state = granted) =>
    glance(found, describeSlots(found, { ...telemetry, hr_bpm: hr }, state));

  expect(see(sensors())).toMatchObject({ title: 'None yet', tone: 'none' });
  expect(see(sensors(trainer, heart), 128)).toEqual({
    title: 'Trainer connected',
    detail: 'Heart rate 128',
    tone: 'none',
  });
  expect(see(sensors(trainer)).detail).toBe('No heart rate sensor');
  expect(see(sensors(heart), 128)).toMatchObject({ title: 'No trainer', tone: 'bad' });
  const away = device({ id: 't', state: 'reconnecting', active_roles: ['trainer'] });
  expect(see(sensors(away)).title).toMatch(/^Trainer: /);
  const lost = device({ id: 'h', state: 'failed', active_roles: ['heart_rate'] });
  expect(see(sensors(trainer, lost))).toMatchObject({ title: 'Trainer connected', tone: 'bad' });
  const blocked = { controllable: false, control: 'blocked', problem: 'Busy.' } as TrainerState;
  expect(see(sensors(trainer), null, blocked).title).toBe('Trainer: not under control');
});

it('names a trainer once, even if its power was chosen as well', () => {
  const both = device({ ...trainer, active_roles: ['trainer', 'power_meter'] });
  const [first, power] = describeSlots(sensors(both), telemetry);
  expect(first).toMatchObject({ who: 'KICKR' });
  expect(power).toMatchObject({ who: 'Measured by the trainer', status: '212 W', tone: 'good' });
});

it('offers no jobs that a trainer in use does anyway', () => {
  const roles = ['trainer', 'power_meter', 'cadence'] as const;
  const idle = device({ id: 't', roles: [...roles] });
  const used = device({ ...idle, active_roles: ['trainer'] });
  expect(offeredRoles(idle, [idle])).toEqual(roles);
  expect(offeredRoles(used, [used])).toEqual(['trainer']);
  // To be taken back from another device, or given up again, they have to be there.
  const pedals = device({ id: 'p', active_roles: ['power_meter'] });
  expect(offeredRoles(used, [used, pedals])).toEqual(['trainer', 'power_meter']);
  const both = device({ ...used, active_roles: ['trainer', 'power_meter'] });
  expect(offeredRoles(both, [both])).toEqual(['trainer', 'power_meter']);
});

it('offers what a trainer in use turns out not to send as the trainer', () => {
  const used = device({ roles: ['trainer', 'power_meter', 'cadence'], active_roles: ['trainer'], state: 'connected' });
  expect(offeredRoles(used, [used])).toEqual(['trainer']); // nothing heard yet
  const noPower = device({ ...used, measures: ['cadence'] });
  expect(offeredRoles(noPower, [noPower])).toEqual(['trainer', 'power_meter']);
  const all = device({ ...used, measures: ['power', 'cadence'] });
  expect(offeredRoles(all, [all])).toEqual(['trainer']);
  const silent = device({ ...used, quiet: true });
  expect(offeredRoles(silent, [silent])).toEqual(used.roles);
});

it('tells the power of a trainer from a power meter', () => {
  const both = device({ roles: ['trainer', 'power_meter'] });
  expect(jobName(both, 'power_meter')).toBe('Power only');
  expect(jobName(both, 'cadence')).toBe('Cadence only');
  expect(jobName(both, 'trainer')).toBe('Trainer');
  expect(jobName({ ...both, active_roles: ['trainer'] }, 'power_meter')).toBe('Power');
  expect(jobName(device({ roles: ['power_meter'] }), 'power_meter')).toBe('Power meter');
});
