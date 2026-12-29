/**
 * Makes the pictures of the routes, `src/ui/pictures/*.webp`: FreeWheel's own worlds,
 * drawn by FreeWheel, one view of every route it ships and one of every landscape for
 * the routes riders add. Run it again when a landscape has changed:
 *
 *   npm run pictures                      all of them, in about three minutes
 *   npm run pictures -- larch-pass coast  just these
 *
 * It needs Chrome (or CHROME=/path/to/one) and a computer whose graphics can draw them.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const WIDTH = 640;
const HEIGHT = 360;
/** All of them together stay below 600 kB. */
const MAX_BYTES = 40_000;
const FOLDER = fileURLToPath(new URL('../src/ui/pictures/', import.meta.url));
const PORT = Number(process.env.PORT ?? 5198);

/** Where along the route, 0 to 1, and which way the camera looks from there. `calm` keeps kangaroos from running out of the picture. */
const VIEWS = {
  'demo-loop': { at: 0.2 },
  'polder-ring': { at: 0.05 },
  'saltbush-straight': { at: 0.05 },
  'heather-hills': { at: 0.05 },
  'cuttlebone-coast': { at: 0.5 },
  'ember-dome': { at: 0.5 },
  'lantern-head': { at: 0.05 },
  'three-walls': { at: 0.2 },
  'larch-pass': { at: 0.5 },
  'long-way-round': { at: 0 },
};

/** For routes without a picture of their own: a view of one that has this landscape. */
const LANDSCAPES = {
  countryside: { of: 'three-walls', at: 0.95 },
  alpine: { of: 'larch-pass', at: 0.65 },
  outback: { of: 'ember-dome', at: 0.8396, yaw: -0.6, lift: 0.12, distance: 4, calm: true },
  coast: { of: 'lantern-head', at: 0.8 },
};

const CHROMES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'google-chrome',
];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openBrowser(profile) {
  const command = CHROMES.find((path) => path && (!/[\\/]/.test(path) || existsSync(path)));
  const child = spawn(
    command,
    [
      ...['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`],
      ...['--no-first-run', '--mute-audio', '--enable-gpu', '--enable-unsafe-webgpu', 'about:blank'],
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const address = await new Promise((resolve, reject) => {
    let said = '';
    child.stderr.on('data', (text) => {
      said += text;
      const found = /ws:\/\/([^/]+)\//.exec(said);
      if (found) resolve(`http://${found[1]}`);
    });
    child.on('error', reject);
    child.on('exit', () => reject(new Error(`Chrome has ended:\n${said}`)));
  });
  return { address, close: () => child.kill() };
}

async function openPage(address, url) {
  const target = await (await fetch(`${address}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const { id: answered, result } = JSON.parse(data);
    waiting.get(answered)?.(result);
    waiting.delete(answered);
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const run = async (code) => {
    const answer = await send('Runtime.evaluate', {
      ...{ expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true },
    });
    if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description);
    return answer.result.value;
  };
  const until = async (condition) => {
    for (const end = Date.now() + 60_000; Date.now() < end; await pause(200)) {
      if (await run(`return Boolean(${condition})`).catch(() => false)) return;
    }
    throw new Error(`Waited too long for: ${condition}`);
  };
  await send('Page.enable');
  // Twice as large and then scaled down: smoother edges in a small picture.
  await send('Emulation.setDeviceMetricsOverride', {
    ...{ width: WIDTH * 2, height: HEIGHT * 2, deviceScaleFactor: 1, mobile: false },
  });
  await send('Page.navigate', { url });
  return { send, run, until };
}

/** As good as fits. */
async function capture({ send }) {
  const clip = { x: 0, y: 0, width: WIDTH * 2, height: HEIGHT * 2, scale: 0.5 };
  for (let quality = 80; ; quality -= 6) {
    const { data } = await send('Page.captureScreenshot', { format: 'webp', quality, clip });
    const picture = Buffer.from(data, 'base64');
    if (picture.length <= MAX_BYTES || quality < 30) return picture;
  }
}

const jobs = [
  ...Object.entries(VIEWS).map(([id, view]) => ({ name: id, of: id, ...view })),
  ...Object.entries(LANDSCAPES).map(([name, view]) => ({ name, ...view })),
];
const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !jobs.some((job) => job.name === name));
if (unknown.length > 0) throw new Error(`There is no view for ${unknown.join(', ')}.`);

const profile = mkdtempSync(join(tmpdir(), 'freewheel-pictures-'));
const server = await createServer({
  ...{ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'warn' },
  server: { port: PORT, strictPort: true, host: '127.0.0.1', hmr: false },
});
let browser;
try {
  await server.listen();
  browser = await openBrowser(profile);
  const page = await openPage(
    browser.address,
    `http://127.0.0.1:${PORT}/?mock=1&quality=high&look=day`,
  );
  const { run, until } = page;
  await until('window.freewheel?.stage.current && !document.querySelector("#curtain") && freewheel.ui.state.routes');
  // The land alone: the rider in the picture would be somebody else.
  await run(`
    document.head.insertAdjacentHTML('beforeend', '<style>.ui { display: none !important }</style>');
    freewheel.scene.getObjectByName('rider').scale.setScalar(1e-6);
  `);
  mkdirSync(FOLDER, { recursive: true });
  let total = 0;
  for (const { name, of, at, yaw = 0, lift = 0.3, distance = 9, calm = false } of jobs) {
    if (wanted.length > 0 && !wanted.includes(name)) continue;
    await run(`
      const { ui } = freewheel;
      ui.leaveTest();
      if (ui.state.routes.selected !== '${of}') ui.chooseRoute('${of}');
    `);
    await until(`freewheel.ui.state.routes.selected === '${of}'
      && freewheel.stage.current.route.name === freewheel.ui.state.route.name
      && freewheel.loading.shown === null`);
    await pause(500);
    await run('freewheel.ui.testRoute()');
    await until('freewheel.test.road');
    await run(`
      const { test } = freewheel;
      const roos = freewheel.scene.getObjectByName('kangaroos')?.userData.mobs.flatMap((mob) => mob.roos) ?? [];
      for (const roo of ${calm} ? roos : []) {
        const { update } = roo;
        // For all it knows, whoever is there is far away.
        roo.update = (dt, _visitor, heightAt) => update.call(roo, dt, { x: 1e6, z: 0 }, heightAt);
      }
      test.position = ${at} * test.road.length;
      Object.assign(test.camera.at, ${JSON.stringify({ yaw, lift, distance })});
    `);
    await pause(2500); // the land there is built, and the light settles
    await run('freewheel.chase.snap()');
    await pause(1500);
    const picture = await capture(page);
    writeFileSync(join(FOLDER, `${name}.webp`), picture);
    total += picture.length;
    console.log(`${name}.webp  ${(picture.length / 1000).toFixed(0)} kB`);
  }
  console.log(`${(total / 1000).toFixed(0)} kB in all`);
} finally {
  browser?.close();
  await server.close();
  await pause(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
