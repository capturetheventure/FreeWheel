import { expect, it } from 'vitest';
import { visitorOf, whichBridge } from './whichBridge';

const at = (href: string) => new URL(href);

it('is where the page came from, if a bridge served it', () => {
  expect(whichBridge(at('http://127.0.0.1:8779/'), true)).toBe('ws://127.0.0.1:8779');
});

it('is on this computer for a page from anywhere else', () => {
  for (const page of ['http://localhost:5173/', 'https://someone.github.io/FreeWheel/']) {
    expect(whichBridge(at(page), false)).toBe('ws://127.0.0.1:8765');
  }
});

it('is the one named in the address before all others', () => {
  const page = at('http://127.0.0.1:8779/?bridge=ws://192.168.1.2:9000');
  expect(whichBridge(page, true)).toBe('ws://192.168.1.2:9000');
});

it('knows who can’t ride from a page on the internet', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
  const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';
  const safari = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  expect(visitorOf(`${mac} ${chrome}`, 0)).toBe('other');
  expect(visitorOf(`${mac} ${safari}`, 0)).toBe('safari');
  expect(visitorOf(`${mac} ${safari}`, 5)).toBe('phone');
  expect(visitorOf(`${windows} ${chrome} Edg/147.0.0.0`, 10)).toBe('windows');
  expect(visitorOf('Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0', 0)).toBe('other');
});
