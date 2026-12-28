import { ASKING_MS, DEFAULT_BRIDGE_URL, SILENCE_MS } from './bridgeSource';

/**
 * Where the bridge is: named in the address, or where this page came from if a
 * bridge served it (`bridge/page.py` puts in the mark), or else on this computer.
 */
export function whichBridge(
  address: { protocol: string; host: string; search: string },
  servedByBridge: boolean,
): string {
  const named = new URLSearchParams(address.search).get('bridge');
  if (named) return named;
  if (!servedByBridge) return DEFAULT_BRIDGE_URL;
  return `${address.protocol === 'https:' ? 'wss' : 'ws'}://${address.host}`;
}

export const servedByBridge = (): boolean =>
  document.querySelector('meta[name="freewheel-bridge"][content="here"]') !== null;

/** Someone who opened a file and has no terminal. */
export const servedByApp = (): boolean =>
  document.querySelector('meta[name="freewheel-app"]') !== null;

/** A page of this computer's own, such as the dev server's or a bridge's. */
export const isLocal = (hostname: string): boolean =>
  ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export const connectWithinMs = (hostname: string): number =>
  isLocal(hostname) ? SILENCE_MS : ASKING_MS;

export type Visitor = 'phone' | 'safari' | 'windows' | 'other';

/** What decides how to help someone who opened this page from the internet. */
export function visitorOf(userAgent: string, touchPoints: number): Visitor {
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (/iPhone|iPad|Android/.test(userAgent)) return 'phone';
  if (/Macintosh/.test(userAgent) && touchPoints > 1) return 'phone';
  if (/Safari\//.test(userAgent) && !/Chrome\/|Chromium\//.test(userAgent)) return 'safari';
  return /Windows/.test(userAgent) ? 'windows' : 'other';
}
