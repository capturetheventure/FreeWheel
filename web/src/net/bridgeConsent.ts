/**
 * A link can name any bridge (`?bridge=`), and a bridge is sent who is riding.
 * So one that may be a stranger's is only connected to after the rider said yes.
 */
type Page = Pick<Location, 'href' | 'host' | 'hostname'>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

export const ALLOWED_KEY = 'freewheel.bridges';

/**
 * Only what can't lie: numbers that no router passes on to the internet, and
 * `.local`, which is asked for in the local network. Any other name may lead
 * anywhere, whatever it looks like.
 */
export function whereIs(hostname: string): 'here' | 'home' | 'elsewhere' {
  const host = hostname.toLowerCase();
  if (host === 'localhost' || host === '[::1]') return 'here';
  const numbers = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (numbers) {
    const [a, b] = [Number(numbers[1]), Number(numbers[2])];
    if (a === 127) return 'here';
    const home =
      a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
    return home ? 'home' : 'elsewhere';
  }
  // fc00::/7 and fe80::/10
  if (/^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host)) return 'home';
  return host.endsWith('.local') ? 'home' : 'elsewhere';
}

/** The address as the browser's WebSocket would read it, or null if it would refuse. */
export function readBridge(address: string, page: Pick<Page, 'href'>): URL | null {
  if (!URL.canParse(address, page.href)) return null;
  const url = new URL(address, page.href);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol === 'https:') url.protocol = 'wss:';
  return url.protocol === 'ws:' || url.protocol === 'wss:' ? url : null;
}

/**
 * A page from the internet is opened in any network, a café's too, and belongs
 * with the bridge on the same computer. So there, the home network is asked
 * about as well.
 */
export function needsConsent(bridge: URL, page: Page): boolean {
  const where = whereIs(bridge.hostname);
  if (where === 'here' || bridge.host === page.host) return false;
  return where === 'elsewhere' || whereIs(page.hostname) === 'elsewhere';
}

/** The bridges that got a yes in this browser. */
export function allowedBridges(store: Store | null): string[] {
  try {
    const saved: unknown = JSON.parse(store?.getItem(ALLOWED_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function save(store: Store | null, bridges: string[]): void {
  try {
    store?.setItem(ALLOWED_KEY, JSON.stringify(bridges));
  } catch {
    // Storage full or blocked: asked again next time.
  }
}

export function forgetBridge(store: Store | null, bridge: string): void {
  save(store, allowedBridges(store).filter((each) => each !== bridge));
}

/** The address to connect to, or null if the rider doesn't want that. */
export async function agreeOnBridge(
  address: string,
  page: Page,
  store: Store | null,
  ask: (host: string) => Promise<boolean>,
): Promise<string | null> {
  const bridge = readBridge(address, page);
  if (!bridge) return address; // the WebSocket refuses it, and the page says that none answers
  if (needsConsent(bridge, page) && !allowedBridges(store).includes(bridge.origin)) {
    if (!(await ask(bridge.host))) return null;
    save(store, [...allowedBridges(store), bridge.origin]);
  }
  return bridge.href;
}

/** This page's address without a bridge in it: it then uses its usual one. */
export function withoutBridge(href: string): string {
  const url = new URL(href);
  url.searchParams.delete('bridge');
  return url.href;
}
