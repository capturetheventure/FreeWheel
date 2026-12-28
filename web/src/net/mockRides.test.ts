import { expect, it } from 'vitest';
import { crc } from './mockFit';
import { MockRides } from './mockRides';
import type { ClientCommand, Ride, RideFile, ServerMessage } from './protocol';

function setup(filesAreGone = false) {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const refusals: string[] = [];
  const mock = new MockRides('Loop', (message) => void seen.push(message), filesAreGone);
  const send = (command: ClientCommand) => mock.handle(command, (why) => void refusals.push(why));
  const last = <T>(type: ServerMessage['type']) =>
    seen.findLast((message) => message.type === type)?.data as T;
  return { mock, refusals, send, last };
}

it('keeps pictures with the ride they were taken on', () => {
  const { mock, send, last, refusals } = setup();
  mock.start();
  const ride_id = mock.current!;
  send({ type: 'rides.add_screenshot', data: { ride_id, moment: 'start', image: 'AA' } });
  const figures = {
    duration_s: 60,
    distance_m: 500,
    avg_power_w: 200,
    max_power_w: 300,
    avg_hr_bpm: null,
    avg_cadence_rpm: null,
    energy_kj: 12,
    elevation_gain_m: null,
  };
  expect(mock.finish(figures, 'Mine', true)).toBe(ride_id);
  send({ type: 'rides.add_screenshot', data: { ride_id, moment: 'finish', image: 'BB' } });
  expect(last<Ride>('rides.updated').screenshots.map((s) => s.moment)).toEqual(['start', 'finish']);
  send({ type: 'rides.get_screenshot', data: { ride_id, moment: 'finish' } });
  expect(last('rides.screenshot')).toMatchObject({ image: 'BB' });
  expect(refusals).toEqual([]);
});

it('hands out a FIT file for every ride', () => {
  const { send, last, refusals } = setup();
  send({ type: 'rides.get_list', data: { limit: 9 } });
  for (const { id } of last<{ rides: Ride[] }>('rides.list').rides) {
    send({ type: 'rides.get_file', data: { ride_id: id } });
    const file = last<RideFile>('rides.file');
    expect(file).toMatchObject({ ride_id: id, file_name: `${id}.fit` });
    const bytes = Uint8Array.from(atob(file.content), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect(atob(file.content).slice(8, 12)).toBe('.FIT');
    expect(view.getUint32(4, true)).toBe(bytes.length - 14 - 2);
    expect(crc(bytes)).toBe(0);
  }
  expect(refusals).toEqual([]);
  send({ type: 'rides.get_file', data: { ride_id: 'x' } });
  expect(refusals).toHaveLength(1);
});

it('can have lost its files', () => {
  const { send, last, refusals } = setup(true);
  send({ type: 'rides.get_list', data: { limit: 1 } });
  const { id } = last<{ rides: Ride[] }>('rides.list').rides[0]!;
  send({ type: 'rides.get_file', data: { ride_id: id } });
  expect(refusals).toHaveLength(1);
});
