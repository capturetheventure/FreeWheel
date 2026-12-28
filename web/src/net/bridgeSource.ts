import { encodeCommand, parseServerMessage, type ClientCommand } from './protocol';
import { SourceEvents, type TelemetrySource } from './source';

export const DEFAULT_BRIDGE_URL = 'ws://127.0.0.1:8765';

const FIRST_RETRY_MS = 500;
const MAX_RETRY_MS = 8000;
/**
 * The bridge sends 20 messages a second. After this much silence the network
 * is gone, even if the browser won't notice for minutes (a tablet that left
 * the Wi-Fi). Also the longest a connection attempt may take, normally.
 */
export const SILENCE_MS = 6000;
/**
 * For a page from the internet, the browser asks the rider first whether it may
 * reach a program on this computer. The attempt waits for the answer, and
 * giving up on it would take the question away from under the rider's mouse.
 */
export const ASKING_MS = 90_000;
const SILENCE_CHECK_MS = 1000;

/** Delay before reconnect attempt `attempt` (0-based): doubles, then levels off. */
export function retryDelayMs(attempt: number): number {
  return Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** attempt);
}

/** The real backend, over a WebSocket that reconnects until `stop()`. */
export class BridgeSource implements TelemetrySource {
  readonly kind = 'bridge';
  private readonly events = new SourceEvents();
  private socket: WebSocket | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setInterval> | undefined;
  private lastSignOfLife = 0;
  private failedAttempts = 0;
  private readonly warned = new Set<string>();

  constructor(
    private readonly url: string = DEFAULT_BRIDGE_URL,
    private readonly connectWithinMs = SILENCE_MS,
  ) {}

  readonly onMessage = this.events.onMessage.bind(this.events);
  readonly onStatus = this.events.onStatus.bind(this.events);

  get status() {
    return this.events.status;
  }

  start(): void {
    if (this.socket || this.retryTimer !== undefined) return;
    this.connect();
  }

  stop(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    clearInterval(this.silenceTimer);
    const socket = this.socket;
    this.socket = null; // first, so its close event is recognised as ours
    socket?.close();
    this.failedAttempts = 0;
    this.events.setStatus({ state: 'idle' });
  }

  send(command: ClientCommand): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(encodeCommand(command, performance.now()));
    return true;
  }

  private connect(): void {
    this.retryTimer = undefined;
    this.events.setStatus({ state: 'connecting' });
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      // Safari on a page from the internet: not even an attempt.
      this.retryLater();
      return;
    }
    this.socket = socket;
    this.lastSignOfLife = performance.now();
    this.silenceTimer = setInterval(() => {
      const patience = socket.readyState === WebSocket.OPEN ? SILENCE_MS : this.connectWithinMs;
      if (performance.now() - this.lastSignOfLife < patience) return;
      this.lost(socket);
      socket.close(); // its close event can take minutes; don't wait for it
    }, SILENCE_CHECK_MS);

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.lastSignOfLife = performance.now();
      this.events.setStatus({ state: 'connected' });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.lastSignOfLife = performance.now();
      this.receive(event.data);
    };
    // A failed connection fires `error` then `close`; `close` alone covers both.
    socket.onclose = () => this.lost(socket);
  }

  private lost(socket: WebSocket): void {
    if (this.socket !== socket) return;
    this.socket = null;
    clearInterval(this.silenceTimer);
    this.retryLater();
  }

  private retryLater(): void {
    const delay = retryDelayMs(this.failedAttempts++);
    this.retryTimer = setTimeout(() => this.connect(), delay);
    this.events.setStatus({ state: 'disconnected', retryAt: performance.now() + delay });
  }

  private receive(raw: unknown): void {
    const result = parseServerMessage(raw);
    if (!result.ok) {
      // Telemetry repeats 20 times a second: say each thing once.
      if (result.reason === 'malformed' && !this.warned.has(result.detail)) {
        this.warned.add(result.detail);
        console.warn(`[bridge] dropped malformed message: ${result.detail}`);
      }
      return;
    }
    // Only a message proves the backend works. Resetting on `open` would
    // hammer a server that accepts connections and drops them at once.
    this.failedAttempts = 0;
    if (result.message.type === 'error') {
      const { code, message } = result.message.data;
      console.warn(`[bridge] ${code}: ${message}`);
    }
    this.events.emit(result.message);
  }
}
