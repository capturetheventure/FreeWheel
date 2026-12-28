import { describe, expect, it, vi } from 'vitest';
import {
  agreeOnBridge,
  allowedBridges,
  forgetBridge,
  needsConsent,
  readBridge,
  whereIs,
  withoutBridge,
} from './bridgeConsent';

const OWN = new URL('http://127.0.0.1:8765/');
const HOSTED = new URL('https://someone.github.io/FreeWheel/');
const STRANGER = 'wss://bridge.example.com:9000';

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
}
const asks = (address: string, page: URL) => needsConsent(readBridge(address, page)!, page);

describe('where an address leads', () => {
  it.each([
    ['here', ['localhost', 'LOCALHOST', '127.0.0.1', '127.8.9.1', '[::1]', '2130706433', '0x7f.1']],
    ['home', ['10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.1.2', '169.254.3.4']],
    ['home', ['[fd12:3456::1]', '[fc00::1]', '[fe80::1]', '[febf::1]', 'my-mac.local']],
    ['elsewhere', ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.1.1', '11.0.0.1', '100.64.0.1']],
    ['elsewhere', ['0.0.0.0', '[::]', '[2001:db8::1]', '[fec0::1]', '[::ffff:8.8.8.8]', '[fd::1]']],
    ['elsewhere', ['192.168.1.2.example.com', '127.0.0.1.example.com', 'localhost.example.com']],
    ['elsewhere', ['my-mac.local.example.com', 'local', 'notlocal', 'fd12.example.com', 'tower']],
  ])('is %s', (where, hosts) => {
    for (const host of hosts) expect([host, whereIs(new URL(`ws://${host}`).hostname)]).toEqual([host, where]);
  });
});

describe('the question', () => {
  it('is for strangers only, on a page of one’s own', () => {
    for (const own of [OWN, new URL('http://localhost:5173/'), new URL('http://192.168.1.20:5173/')]) {
      expect(asks('ws://127.0.0.1:8777', own)).toBe(false);
      expect(asks('ws://192.168.1.2:8765', own)).toBe(false);
      expect(asks(STRANGER, own)).toBe(true);
    }
  });

  it('is also for the home network on a page from the internet, which may be in any', () => {
    expect(asks('ws://127.0.0.1:8777', HOSTED)).toBe(false);
    expect(asks('ws://192.168.1.2:8765', HOSTED)).toBe(true);
    expect(asks('wss://someone.github.io', HOSTED)).toBe(false);
  });

  it.each([
    'ws://127.0.0.1@evil.example',
    'ws://127.0.0.1:8765@evil.example',
    '//evil.example',
    'https://evil.example',
    '\\\\evil.example',
    ' ws://evil.example#127.0.0.1',
  ])('sees through %s', (address) => {
    expect(readBridge(address, OWN)!.hostname).toBe('evil.example');
    expect(asks(address, OWN)).toBe(true);
  });

  it('names the address, and a yes is remembered for that one', async () => {
    const store = memory();
    const ask = vi.fn(async () => true);
    expect(await agreeOnBridge(STRANGER, OWN, store, ask)).toBe(`${STRANGER}/`);
    expect(ask).toHaveBeenCalledExactlyOnceWith('bridge.example.com:9000');
    await agreeOnBridge(`${STRANGER}/again`, OWN, store, ask);
    expect(ask).toHaveBeenCalledTimes(1);
    await agreeOnBridge('wss://bridge.example.com:9001', OWN, store, ask);
    await agreeOnBridge('ws://bridge.example.com:9000', OWN, store, ask);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('comes again after a no, and after a yes was taken back', async () => {
    const store = memory();
    expect(await agreeOnBridge(STRANGER, OWN, store, async () => false)).toBeNull();
    expect(allowedBridges(store)).toEqual([]);
    await agreeOnBridge(STRANGER, OWN, store, async () => true);
    expect(allowedBridges(store)).toEqual([STRANGER]);
    forgetBridge(store, STRANGER);
    expect(await agreeOnBridge(STRANGER, OWN, store, async () => false)).toBeNull();
  });

  it('comes every time where nothing can be remembered', async () => {
    const ask = vi.fn(async () => true);
    for (let i = 0; i < 2; i++) await agreeOnBridge(STRANGER, OWN, null, ask);
    const broken = { ...memory(), getItem: () => '{"not": "a list"}' };
    await agreeOnBridge(STRANGER, OWN, broken, ask);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('is not asked about this computer or about nonsense', async () => {
    const ask = vi.fn(async () => true);
    expect(await agreeOnBridge('ws://127.0.0.1:8765', HOSTED, null, ask)).toBe('ws://127.0.0.1:8765/');
    expect(await agreeOnBridge('evil.example:9000', OWN, null, ask)).toBe('evil.example:9000');
    expect(ask).not.toHaveBeenCalled();
  });
});

it('leaves the rest of the address as it was', () => {
  expect(withoutBridge(`${OWN.href}?look=golden&bridge=${STRANGER}`)).toBe(`${OWN.href}?look=golden`);
});
