import { expect, it } from 'vitest';
import { MockProfiles } from './mockProfiles';
import { MockRides } from './mockRides';
import {
  encodeCommand,
  parseServerMessage,
  type ClientCommand,
  type RidesList,
  type RiderProfile,
  type ServerMessage,
} from './protocol';

const TOM = { name: 'Alex', rider_mass_kg: 80, bike_mass_kg: 8, ftp_w: 250, height_cm: 180, kit: 'blue', auto_pause: true, trainer_difficulty_pct: 100, ghost: 'best' };

it('plays the riders of the bridge, and finds the rides of each', () => {
  const seen: Pick<ServerMessage, 'type' | 'data'>[] = [];
  const refusals: string[] = [];
  const last = <T>(type: ServerMessage['type']) =>
    seen.findLast((message) => message.type === type)?.data as T;
  const mock = new MockProfiles((message) => void seen.push(message));
  const rides = new MockRides('Loop', (m) => void seen.push(m), false, undefined, (id) => mock.find(id));
  const refuse = (why: string) => void refusals.push(why);
  const send = (command: ClientCommand, riding: string | null = null) =>
    mock.handle(command, riding, refuse) || rides.handle(command, refuse);

  send({ type: 'profiles.add', data: TOM });
  const { profile_id } = last<{ profile_id: string }>('profiles.added');
  send({ type: 'profiles.remove', data: { profile_id } });
  expect(refusals.pop()).toContain('last');
  send({ type: 'profiles.add', data: { ...TOM, name: 'Anna' } });
  send({ type: 'profiles.add', data: { ...TOM, name: 'anna' } });
  expect(refusals.pop()).toContain('already');
  send({ type: 'profiles.remove', data: { profile_id } }, profile_id);
  expect(refusals.pop()).toContain('riding');

  // One from before goes by its label.
  send({ type: 'rides.get_list', data: { limit: 9, profile_id } });
  expect(last<RidesList>('rides.list').rides.map(({ label }) => label)).toEqual(['Alex']);
  send({ type: 'profiles.remove', data: { profile_id } });
  expect(last<{ profiles: RiderProfile[] }>('profiles.list').profiles).toHaveLength(1);
  send({ type: 'rides.get_list', data: { limit: 9, profile_id } });
  expect(refusals.pop()).toContain('any more');
});

it('puts only what the bridge knows into a message', () => {
  const encode = (command: ClientCommand) => JSON.parse(encodeCommand(command, 0)).data;
  const more = { ...TOM, ftp_w: 250.4, shoes: 44 };
  expect(encode({ type: 'profiles.add', data: more })).toEqual(TOM);
  expect(encode({ type: 'profiles.change', data: { profile_id: 'a', kit: 'white' } })).toEqual({
    ...{ profile_id: 'a', kit: 'white' },
  });
  expect(encode({ type: 'profiles.change', data: { profile_id: 'a', kit: null } })).toEqual({
    profile_id: 'a',
  });
});

it('reads the riders of a newer bridge', () => {
  const data = { profiles: [{ ...TOM, id: 'a', shoes: 44 }] };
  const result = parseServerMessage(JSON.stringify({ type: 'profiles.list', v: 1, ts: 0, data }));
  expect(result).toMatchObject({ ok: true, message: { data: { profiles: [{ ...TOM, id: 'a' }] } } });
});
