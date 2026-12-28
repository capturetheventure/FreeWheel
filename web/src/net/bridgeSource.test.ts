import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ASKING_MS, BridgeSource, retryDelayMs, SILENCE_MS } from './bridgeSource';

class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  close() {
    this.drop();
  }
  send(text: string) {
    this.sent.push(text);
  }
}

const latest = () => FakeSocket.all.at(-1)!;
const errorFrame = JSON.stringify({
  type: 'error',
  v: 1,
  ts: 1,
  data: { code: 'not_ready', message: 'no' },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  FakeSocket.all = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('backs off up to a limit', () => {
  expect([0, 1, 2, 3, 4, 50].map(retryDelayMs)).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
});

it('reconnects, waiting longer until a message proves the backend works', () => {
  const source = new BridgeSource('ws://test');
  source.start();
  latest().drop();
  vi.advanceTimersByTime(500);
  expect(FakeSocket.all).toHaveLength(2);

  // Accepting and dropping without a message counts as a failure.
  latest().open();
  expect(source.status.state).toBe('connected');
  latest().drop();
  vi.advanceTimersByTime(999);
  expect(FakeSocket.all).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(FakeSocket.all).toHaveLength(3);

  latest().open();
  latest().onmessage?.({ data: errorFrame });
  latest().drop();
  vi.advanceTimersByTime(500);
  expect(FakeSocket.all).toHaveLength(4);
});

it('waits for the rider to answer the browser, but only for the connection', () => {
  const source = new BridgeSource('ws://test', ASKING_MS);
  source.start();
  vi.advanceTimersByTime(ASKING_MS - 1000);
  expect(source.status.state).toBe('connecting');
  latest().open();
  vi.advanceTimersByTime(SILENCE_MS + 1000);
  expect(source.status.state).not.toBe('connected');
});

it('survives a browser that refuses to even try', () => {
  vi.stubGlobal(
    'WebSocket',
    class {
      constructor() {
        throw new DOMException('insecure', 'SecurityError');
      }
    },
  );
  const source = new BridgeSource('ws://test');
  source.start();
  expect(source.status.state).toBe('disconnected');
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.advanceTimersByTime(500);
  expect(source.status.state).toBe('connecting');
});

it('stays stopped', () => {
  const source = new BridgeSource('ws://test');
  source.start();
  latest().open();
  source.stop();
  vi.advanceTimersByTime(60_000);
  expect(FakeSocket.all).toHaveLength(1);
  expect(source.status.state).toBe('idle');
});

it('sends only while connected', () => {
  const source = new BridgeSource('ws://test');
  source.start();
  expect(source.send({ type: 'session.pause' })).toBe(false);
  latest().open();
  expect(source.send({ type: 'session.pause' })).toBe(true);
  expect(JSON.parse(latest().sent[0]!)).toMatchObject({ type: 'session.pause', data: {} });
});

it('gives up on a connection that went silent', () => {
  const source = new BridgeSource('ws://test');
  source.start();
  latest().open();
  vi.advanceTimersByTime(SILENCE_MS - 1000);
  latest().onmessage?.({ data: errorFrame });
  vi.advanceTimersByTime(SILENCE_MS - 1000);
  expect(source.status.state).toBe('connected');
  vi.advanceTimersByTime(1000);
  expect(source.status.state).toBe('disconnected');
  vi.advanceTimersByTime(500);
  expect(FakeSocket.all).toHaveLength(2);
});
