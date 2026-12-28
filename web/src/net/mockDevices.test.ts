import { expect, it } from 'vitest';
import { MockDevices } from './mockDevices';

const pass = (devices: MockDevices, seconds: number) => {
  for (let i = 0; i < seconds * 20; i++) devices.step(0.05);
};
const get = (devices: MockDevices, id: string) =>
  devices.snapshot().devices.find((d) => d.id === id);

it('finds devices one after another and stops by itself', () => {
  const devices = new MockDevices();
  expect(devices.snapshot().devices).toHaveLength(1);
  devices.startScan(10);
  pass(devices, 2);
  expect(devices.snapshot()).toMatchObject({ scanning: true });
  expect(devices.snapshot().devices).toHaveLength(2);
  pass(devices, 9);
  expect(devices.snapshot().scanning).toBe(false);
  expect(devices.snapshot().devices).toHaveLength(4);
});

it('gives a role to one device at a time', () => {
  const devices = new MockDevices();
  devices.startScan(10);
  pass(devices, 10);
  devices.connect('mock-trainer', 'power_meter');
  devices.connect('mock-pedals', 'power_meter');
  expect(get(devices, 'mock-trainer')?.active_roles).toEqual(['trainer']);
  expect(get(devices, 'mock-pedals')).toMatchObject({ state: 'connecting' });
  pass(devices, 2);
  expect(get(devices, 'mock-pedals')).toMatchObject({ state: 'connected', connected: true });

  devices.disconnect('mock-pedals');
  expect(get(devices, 'mock-pedals')).toMatchObject({ state: 'available', active_roles: [] });
});

it('fails once with a reason, then gets there by itself', () => {
  const devices = new MockDevices();
  devices.startScan(10);
  pass(devices, 5);
  devices.connect('mock-cadence', 'cadence');
  pass(devices, 4);
  expect(get(devices, 'mock-cadence')).toMatchObject({
    state: 'failed',
    error: { reason: 'not_found' },
  });
  pass(devices, 12);
  expect(devices.isConnected('cadence')).toBe(true);
});

it('says why it turns a request down', () => {
  const devices = new MockDevices();
  expect(devices.connect('nope', 'trainer')).toContain('unknown');
  expect(devices.connect('mock-trainer', 'heart_rate')).toContain("can't");
  expect(new MockDevices(true).startScan(5)).toContain('Bluetooth is off');
});

it('starts with nothing chosen among many, and tells what the chosen one can do', () => {
  const devices = new MockDevices(false, true);
  expect(devices.snapshot().devices).toEqual([]);
  expect(devices.trainer).toBeNull();
  devices.startScan(10);
  pass(devices, 10);
  const { devices: found } = devices.snapshot();
  expect(found.length).toBeGreaterThan(6);
  expect(found.every((d) => d.active_roles.length === 0)).toBe(true);
  devices.connect('mock-trainer-2', 'trainer');
  pass(devices, 2);
  expect(devices.trainer).toMatchObject({ road: 'none', holds_power: true });
  expect(devices.measures('cadence')).toBe(true);
});
