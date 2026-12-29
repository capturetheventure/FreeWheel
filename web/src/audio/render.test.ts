import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rideSound } from './mapping';
import { bands, db, dc, peak, pulse, rms, sharpest } from './measure';
import { SCENE_RATE, SCENES } from './scenes';

/*
 * Node can't play audio nodes, a browser can: Chrome renders the scenes of
 * `scenes.ts` without a window, and they are measured here. Skipped where there
 * is no Chrome. With `SOUND_DIR=folder` they are written there, to listen to.
 */

const CHROME = [
  process.env.CHROME_PATH ?? '',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((path) => path !== '' && existsSync(path));

/** Whether a process and all it starts can be ended together. */
const GROUPS = process.platform !== 'win32';

/** What `sharpest` finds in the ride stays below this; the most is a stone under the tyres, at 3. */
const CLICK = 4;

type Sides = [Float32Array, Float32Array];

const PAGE = `
import { render, SCENES } from 'scenes';
const longer = Number(new URLSearchParams(location.search).get('longer'));
const work = Object.entries(SCENES).sort(([, a], [, b]) => b.seconds - a.seconds);
const next = async () => {
  for (let entry; (entry = work.shift()); ) {
    const [name, scene] = entry;
    try {
      await fetch('/scene/' + name, { method: 'POST', body: new Blob(await render(name.startsWith('ambience') ? { ...scene, seconds: scene.seconds * longer } : scene)) });
    } catch (error) {
      await fetch('/failed/' + name, { method: 'POST', body: String(error?.stack ?? error) });
    }
  }
};
void Promise.all([next(), next(), next(), next(), next(), next()]);
`;

// Millions of numbers to go through, on a machine that may be busy.
describe.skipIf(!CHROME)('rendered by a browser', { timeout: 30_000 }, () => {
  const sounds = new Map<string, Sides>();
  let server: Server;
  let chrome: ChildProcess | undefined;
  let profile: string | undefined;

  beforeAll(async () => {
    const script = await bundle();
    // Not sooner: without Chrome nobody would remove it.
    profile = mkdtempSync(join(tmpdir(), 'freewheel-sound-'));
    await new Promise<void>((resolve, reject) => {
      server = createServer((request, response) => {
        const [, what, name = ''] = request.url!.split('?')[0]!.split('/');
        const body: Buffer[] = [];
        request.on('data', (part: Buffer) => body.push(part));
        request.on('end', () => {
          if (request.method === 'GET') {
            response.setHeader('content-type', 'text/html');
            return response.end(what === '' ? `<!doctype html><script type="module">${script}</script>` : '');
          }
          response.end();
          const data = Buffer.concat(body);
          if (what === 'failed') return reject(new Error(`${name}: ${data.toString()}`));
          const samples = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
          sounds.set(name, [samples.subarray(0, samples.length / 2), samples.subarray(samples.length / 2)]);
          if (sounds.size === Object.keys(SCENES).length) resolve();
        });
      });
      server.listen(0, '127.0.0.1', () => {
        chrome = spawn(
          CHROME!,
          [
            '--headless=new', '--no-first-run', '--use-mock-keychain', '--disable-extensions',
            '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio',
            `--user-data-dir=${profile}`, `http://127.0.0.1:${(server.address() as AddressInfo).port}/?longer=${process.env.SOUND_DIR ? 2.5 : 1}`,
          ],
          { stdio: 'ignore', detached: GROUPS },
        );
        process.once('exit', end);
        chrome.on('error', reject);
        chrome.on('exit', () => reject(new Error('Chrome closed before all was rendered')));
      });
    });
    if (process.env.SOUND_DIR) {
      write(process.env.SOUND_DIR, sounds);
      writeFileSync(join(process.env.SOUND_DIR, 'levels.md'), report(sounds));
    }
  }, 60_000);

  /** Ends Chrome with its helpers. One left alone goes on writing to the profile. */
  const end = () => {
    if (chrome?.pid === undefined) return;
    try {
      if (GROUPS) process.kill(-chrome.pid, 'SIGKILL');
      else chrome.kill('SIGKILL');
    } catch {
      // None of them is left.
    }
  };

  afterAll(async () => {
    server?.close();
    // One that crashed has a signal in place of an exit code.
    if (chrome?.pid !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
      const gone = new Promise((resolve) => chrome!.once('exit', resolve));
      end();
      await gone;
    } else end();
    process.off('exit', end);
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, 30_000);

  /** Between two times, both sides one after the other. */
  const part = (name: string, from: number, to: number): Sides =>
    sounds.get(name)!.map((side) => side.subarray(from * SCENE_RATE, to * SCENE_RATE)) as Sides;
  const level = (name: string, from: number, to: number) =>
    db(Math.hypot(...part(name, from, to).map(rms)) / Math.SQRT2);

  it('never clips, and has no offset', () => {
    for (const [name, sides] of sounds) {
      for (const side of sides) {
        expect(dc(side), name).not.toBeNaN(); // one bad sample would be enough
        expect(db(peak(side)), name).toBeLessThan(-6.5); // 6 dB below what full volume makes of it
        expect(Math.abs(dc(side)), name).toBeLessThan(2e-4);
      }
    }
  });

  it('is loud enough to be there and quiet enough to stay on', () => {
    const settled = (name: string) => level(name, 4, 8);
    expect(settled('standing-still')).toBeLessThan(-47);
    for (const [name, low, high] of [
      ['riding-25-kmh', -39, -32],
      ['riding-25-kmh-outback-chip-seal', -38, -30],
      ['climbing-9-kmh-300-w', -45, -36],
      ['coasting-25-kmh', -39, -31],
      ['coasting-60-kmh', -37, -31],
    ] as const) {
      expect(settled(name), name).toBeGreaterThan(low);
      expect(settled(name), name).toBeLessThan(high);
    }
    // Descents last for minutes. Faster is louder, but never by much.
    const speeds = [25, 45, 60, 80].map((kmh) => settled(`coasting-${kmh}-kmh`));
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]!).toBeGreaterThan(speeds[i - 1]!);
    expect(speeds[3]! - speeds[0]!).toBeLessThan(6);
    for (const name of sounds.keys()) {
      if (!name.startsWith('ambience')) continue;
      expect(level(name, 4, 24), name).toBeLessThan(-42);
      expect(level(name, 4, 24), name).toBeGreaterThan(-68);
    }
    for (const landscape of ['countryside', 'alpine', 'outback', 'coast']) {
      const at = (look: string) => level(`ambience-${landscape}-${look}`, 4, 24);
      expect(at('golden'), landscape).toBeLessThan(at(landscape === 'coast' ? 'day-beach' : 'day'));
    }
  });

  it('blows and rolls like air and rubber, not like plain noise', () => {
    // White noise has 3 dB more in each octave; this has less and less.
    for (const name of ['coasting-60-kmh', 'riding-25-kmh']) {
      const [low, mid, high, top] = bands(part(name, 3, 8)[0], SCENE_RATE, [
        [150, 600], [600, 2400], [2400, 9600], [9600, 20000],
      ]) as [number, number, number, number];
      expect(low - mid, name).toBeGreaterThan(2);
      expect(mid - high, name).toBeGreaterThan(-3);
      expect(low - high, name).toBeGreaterThan(6);
      expect(high - top, name).toBeGreaterThan(10);
    }
    // The wind isn't steady, nor the same in both ears.
    const [left, right] = part('coasting-60-kmh', 2, 8);
    const levels = Array.from({ length: 24 }, (_, i) =>
      db(rms(left.subarray(i * SCENE_RATE * 0.25, (i + 1) * SCENE_RATE * 0.25))),
    );
    expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(3);
    let both = 0;
    for (let i = 0; i < left.length; i++) both += (left[i]! * right[i]!) / left.length;
    expect(both / (rms(left) * rms(right))).toBeLessThan(0.8);
  });

  it('ticks when the pedals stop', () => {
    const high = (from: number, to: number) =>
      bands(part('stops-pedalling-at-35-kmh', from, to)[0], SCENE_RATE, [[2200, 5000]])[0]!;
    expect(high(6, 9)).toBeGreaterThan(high(1.5, 4.4));
    // As often as the wheel says. The pawls aren't quite even, so in short pieces.
    for (const [name, kmh] of [['coasting-25-kmh', 25], ['coasting-60-kmh', 60]] as const) {
      const { tickHz } = rideSound({ speedMps: kmh / 3.6, cadenceRpm: 0, powerW: 0 });
      const at = (hz: number) => {
        const pieces = Array.from({ length: 30 }, (_, i) =>
          pulse(part(name, 3 + i * 0.15, 3.15 + i * 0.15)[0], SCENE_RATE, hz));
        return pieces.reduce((a, b) => a + b) / pieces.length;
      };
      expect(at(tickHz), name).toBeGreaterThan(3 * at(tickHz * 1.4));
    }
  });

  it('makes no click when values jump', () => {
    const quiet = ['beach-headland-beach', 'chip-seal-comes-and-goes', 'jumps', 'pause-and-resume', 'loading-and-back', 'mute-and-back', 'stops-pedalling-at-35-kmh'];
    for (const name of quiet) {
      for (const side of sounds.get(name)!) {
        const { ratio, at } = sharpest(side, SCENE_RATE);
        expect(ratio, `${name} at ${at} s`).toBeLessThan(CLICK);
      }
    }
  });

  it('has no click in the calls of the outback, nor in waves and gulls', () => {
    const names = [...sounds.keys()].filter((name) => /^ambience-(outback|coast)/.test(name));
    expect(names).toHaveLength(7);
    for (const look of names) {
      for (const side of sounds.get(look)!) {
        const { ratio, at } = sharpest(side, SCENE_RATE);
        expect(ratio, `${look} at ${at} s`).toBeLessThan(CLICK);
      }
    }
  });

  it('has a sea that comes and goes, stays below the ride, and gets quiet up on a headland', () => {
    const seconds = (name: string) => Array.from({ length: 34 }, (_, i) => level(name, 4 + i, 5 + i));
    const beach = seconds('ambience-coast-day-beach');
    const riding = level('riding-25-kmh', 4, 8);
    expect(Math.max(...beach) - Math.min(...beach)).toBeGreaterThan(6);
    expect(Math.max(...beach)).toBeLessThan(riding);
    expect(level('ambience-coast-day-beach', 4, 38)).toBeLessThan(riding - 6);
    expect(level('ambience-coast-day-headland', 4, 38)).toBeLessThan(level('ambience-coast-day-beach', 4, 38) - 4);
    // Riding there is hardly louder than riding elsewhere on such a road.
    expect(level('riding-25-kmh-coast', 4, 8) - level('riding-25-kmh-outback-chip-seal', 4, 8)).toBeLessThan(1.5);
    // Water, not hiss: most of it is low.
    const [low, mid, high] = bands(part('ambience-coast-day-beach', 4, 38)[1], SCENE_RATE, [[100, 800], [800, 3000], [3000, 12000]]) as [number, number, number];
    expect(low - mid).toBeGreaterThan(1);
    expect(mid - high).toBeGreaterThan(1);
  });

  it('is a little rougher on chip seal', () => {
    const on = level('chip-seal-comes-and-goes', 4, 5.9);
    const off = level('chip-seal-comes-and-goes', 7.5, 9);
    expect(on - off).toBeGreaterThan(1);
    expect(on - off).toBeLessThan(5);
  });

  it('would notice a click', () => {
    // The same sound, switched off from one sample to the next instead of faded.
    const [side] = part('pause-and-resume', 1.5, 2.9);
    const found = Array.from({ length: 40 }, (_, i) => {
      const cut = side.slice();
      cut.fill(0, Math.round((0.1 + i * 0.03) * SCENE_RATE));
      return sharpest(cut, SCENE_RATE).ratio > CLICK;
    });
    expect(found.filter(Boolean).length).toBeGreaterThan(20);
  });

  it('is gone in a pause, while loading and when muted, and comes back', () => {
    for (const [name, off, on] of [
      ['pause-and-resume', 4.8, 8], ['loading-and-back', 4.6, 7], ['mute-and-back', 4, 6],
    ] as const) {
      expect(level(name, 2, 2.9), name).toBeGreaterThan(-45);
      expect(level(name, off, off + 0.3), name).toBeLessThan(-70);
      expect(level(name, on, on + 0.9), name).toBeGreaterThan(-45);
    }
  });

  it('has cues that stand out from the ride and end in silence', () => {
    for (const [name, sides] of sounds) {
      if (!name.startsWith('cue')) continue;
      expect(db(peak(sides[0])), name).toBeGreaterThan(-26);
      expect(level(name, 0, 0.25), name).toBeLessThan(-100);
      expect(level(name, 2.3, 2.5), name).toBeLessThan(-60);
    }
  });
});

/** The scenes as one script for the page. */
async function bundle(): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    root: fileURLToPath(new URL('.', import.meta.url)),
    plugins: [
      {
        name: 'page',
        resolveId: (id) =>
          id === 'page' ? '\0page' : id === 'scenes' ? fileURLToPath(new URL('./scenes.ts', import.meta.url)) : null,
        load: (id) => (id === '\0page' ? PAGE : null),
      },
    ],
    build: { write: false, minify: false, rolldownOptions: { input: 'page' } },
  })) as Rolldown.RolldownOutput;
  return result.output[0].code;
}

/** Decibels below full scale, and how the energy of the left side is spread, below its strongest band. */
function report(sounds: Map<string, Sides>): string {
  const edges = [[60, 250], [250, 1000], [1000, 4000], [4000, 16000]] as const;
  const rows = [...sounds].sort(([a], [b]) => a.localeCompare(b)).map(([name, sides]) => {
    const spread = bands(sides[0], SCENE_RATE, edges);
    const figures = [
      db(Math.hypot(...sides.map(rms)) / Math.SQRT2), db(Math.max(...sides.map(peak))),
      ...spread.map((band) => band - Math.max(...spread)),
    ];
    return `| ${[name, ...figures.map((x) => x.toFixed(0))].join(' | ')} |`;
  });
  return `| scene | rms | peak | 60-250 Hz | -1 kHz | -4 kHz | -16 kHz |\n${'| --- '.repeat(7)}|\n${rows.join('\n')}\n`;
}

/** 16 bit, two channels, as loud as in the app. */
function write(folder: string, sounds: Map<string, Sides>): void {
  mkdirSync(folder, { recursive: true });
  for (const [name, [left, right]] of sounds) {
    const wav = Buffer.alloc(44 + left.length * 4);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(2, 22);
    wav.writeUInt32LE(SCENE_RATE, 24);
    wav.writeUInt32LE(SCENE_RATE * 4, 28);
    wav.writeUInt16LE(4, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(left.length * 4, 40);
    for (let i = 0; i < left.length; i++) {
      for (const [side, samples] of [left, right].entries()) {
        const x = Math.min(Math.max(samples[i]!, -1), 1);
        wav.writeInt16LE(Math.round(x * 32767), 44 + i * 4 + side * 2);
      }
    }
    writeFileSync(join(folder, `${name}.wav`), wav);
  }
}
