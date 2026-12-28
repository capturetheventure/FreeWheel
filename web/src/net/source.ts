import type { ClientCommand, ServerMessage } from './protocol';

export type ConnectionStatus =
  | { state: 'idle' }
  | { state: 'connecting' }
  | { state: 'connected' }
  /** `retryAt` is on the `performance.now()` clock. */
  | { state: 'disconnected'; retryAt: number };

export type Unsubscribe = () => void;

/**
 * Where a ride comes from. Everything downstream depends on this interface
 * and can't tell the bridge from the mock except by `kind`, which exists only
 * so the UI can label it.
 */
export interface TelemetrySource {
  readonly kind: 'bridge' | 'mock';
  readonly status: ConnectionStatus;
  start(): void;
  stop(): void;
  /** Returns false if the command wasn't sent because there's no connection. */
  send(command: ClientCommand): boolean;
  onMessage(listener: (message: ServerMessage) => void): Unsubscribe;
  onStatus(listener: (status: ConnectionStatus) => void): Unsubscribe;
}

/** Listener set and status bookkeeping shared by the implementations. */
export class SourceEvents {
  status: ConnectionStatus = { state: 'idle' };
  private readonly messageListeners = new Set<(message: ServerMessage) => void>();
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();

  onMessage(listener: (message: ServerMessage) => void): Unsubscribe {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatus(listener: (status: ConnectionStatus) => void): Unsubscribe {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  emit(message: ServerMessage): void {
    for (const listener of this.messageListeners) listener(message);
  }

  setStatus(status: ConnectionStatus): void {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }
}
