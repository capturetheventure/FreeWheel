/**
 * Makes the pictures of the routes, `src/ui/pictures/*.webp`: FreeWheel's own worlds,
 * drawn by FreeWheel, one view of every route it ships and one of every landscape for
 * the routes riders add. Run it again when a landscape has changed:
 *
 *   npm run pictures                      all of them, in two to three minutes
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

/**
 * What is worth a picture on each route. The light is that of `src/route/light.ts`, in which
 * a ride there starts, so look at the picture again when it changes. The road needn't be in
 * it. The page lays the course's profile over the lowest third, so nothing that matters
 * should be there.
 *
 * `at`: where along the route, 0 to 1. `side`: metres right of the middle of the road there,
 * and `up`: above the ground. `turn`: which way the camera looks, radians to the right of where
 * the road goes, and `pitch`: how far upwards. `fov`: from top to bottom, degrees.
 */
const VIEWS = {
  // The chapel down in the valley.
  'demo-loop': { at: 0.0556, side: 6, up: 4, turn: 1.38, pitch: -0.24, fov: 44 },
  // Farms against the evening sky.
  'polder-ring': { at: 0.7222, side: 7, up: 2, turn: 1.25, pitch: 0.05, fov: 40 },
  // A dome behind desert oaks.
  'saltbush-straight': { at: 0.3889, side: 8, up: 2, turn: 2.1, pitch: 0.07, fov: 42 },
  // The sun goes down behind a field of wheat.
  'heather-hills': { at: 0.1667, side: -6, up: 3, turn: 3.7, pitch: 0, fov: 50 },
  // White sand and turquoise water.
  'cuttlebone-coast': { at: 0.3889, side: 7, up: 7, turn: 2.05, pitch: -0.08, fov: 48 },
  // The dome itself, in the last light.
  'ember-dome': { at: 0.7222, side: -9, up: 2.5, turn: 4.61, pitch: 0.12, fov: 46 },
  // The island in the evening.
  'lantern-head': { at: 0.6111, side: 7, up: 4, turn: 1.15, pitch: -0.04, fov: 48 },
  // Up between the trees.
  'three-walls': { at: 0.3889, side: 0, up: 4, turn: 3.05, pitch: -0.08, fov: 52 },
  // The towers above the clouds, glowing.
  'larch-pass': { at: 0.5, side: -7, up: 4, turn: 4.6, pitch: 0.05, fov: 44 },
  // Hay, and mountains far away.
  'long-way-round': { at: 0.6111, side: -7, up: 4, turn: 4.85, pitch: 0.02, fov: 40 },
};

/** For routes without a picture of their own: a view of one that has this landscape. */
const LANDSCAPES = {
  countryside: { of: 'polder-ring', at: 0.0556, side: 7, up: 2, turn: 0.95, pitch: 0.05, fov: 44 },
  alpine: { of: 'larch-pass', at: 0.7222, side: -7, up: 4, turn: 5.4, pitch: 0.1, fov: 42 },
  // Kangaroos, and a dome behind them.
  outback: { of: 'ember-dome', at: 0.1375, side: 2.5, up: 1.6, turn: 1.1, pitch: -0.03, fov: 36 },
  coast: { of: 'cuttlebone-coast', at: 0.6111, side: 7, up: 7, turn: 2.3, pitch: -0.06, fov: 50 },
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
  const close = () => send('Page.close');
  return { send, run, until, close };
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

/** The camera stands where `view` says instead of following the rider, who isn't in the picture. */
const TAKE_THE_CAMERA = `
  document.head.insertAdjacentHTML('beforeend', '<style>.ui { display: none !important }</style>');
  freewheel.scene.getObjectByName('rider').scale.setScalar(1e-6);
  const { chase } = freewheel;
  const { update } = chase;
  chase.update = (target) => {
    update.call(chase, target);
    if (!window.view) return;
    const { side, up, turn, pitch, fov } = window.view;
    const { camera } = chase;
    const { position, heading, groundHeight } = target;
    const x = position.x + Math.cos(heading) * side;
    const z = position.z + Math.sin(heading) * side;
    camera.position.set(x, groundHeight(x, z) + up, z);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    const y = camera.position.y + Math.tan(pitch);
    camera.lookAt(x + Math.sin(heading + turn), y, z - Math.cos(heading + turn));
  };
`;

/** Kangaroos stay where they are: for all they know, whoever is there is far away. */
const CALM = `
  const mobs = freewheel.scene.getObjectByName('kangaroos')?.userData.mobs ?? [];
  for (const roo of mobs.flatMap((mob) => mob.roos)) {
    const { update } = roo;
    roo.update = (dt, _visitor, heightAt) => update.call(roo, dt, { x: 1e6, z: 0 }, heightAt);
  }
`;

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !(name in VIEWS || name in LANDSCAPES));
if (unknown.length > 0) throw new Error(`There is no view for ${unknown.join(', ')}.`);

const profile = mkdtempSync(join(tmpdir(), 'freewheel-pictures-'));
const server = await createServer({
  ...{ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'warn' },
  server: { port: PORT, strictPort: true, host: '127.0.0.1', hmr: false },
});
let browser;
try {
  await server.listen();
  const { LIGHT, USUAL_LIGHT } = await server.ssrLoadModule('/src/route/light.ts');
  const lights = Object.assign({}, ...Object.values(LIGHT));
  const jobs = [
    ...Object.entries(VIEWS).map(([id, view]) => ({ name: id, of: id, look: lights[id], ...view })),
    ...Object.entries(LANDSCAPES).map(([name, view]) => ({ name, look: USUAL_LIGHT, ...view })),
  ];
  browser = await openBrowser(profile);
  mkdirSync(FOLDER, { recursive: true });
  let total = 0;
  for (const look of new Set(jobs.map((job) => job.look))) {
    const now = jobs.filter((job) => job.look === look && (wanted.length === 0 || wanted.includes(job.name)));
    if (now.length === 0) continue;
    const page = await openPage(browser.address, `http://127.0.0.1:${PORT}/?mock=1&quality=high&look=${look}`);
    const { run, until, close } = page;
    await until('window.freewheel?.stage.current && !document.querySelector("#curtain") && freewheel.ui.state.routes');
    await run(TAKE_THE_CAMERA);
    let there = null;
    for (const { name, of, at, ...view } of now.sort((a, b) => a.of.localeCompare(b.of))) {
      if (there !== of) {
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
        await run(CALM);
        there = of;
      }
      await run(`
        freewheel.test.position = ${at} * freewheel.test.road.length;
        window.view = ${JSON.stringify(view)};
      `);
      await pause(4000); // the land there is built, and the light settles
      const picture = await capture(page);
      writeFileSync(join(FOLDER, `${name}.webp`), picture);
      total += picture.length;
      console.log(`${name}.webp  ${(picture.length / 1000).toFixed(0)} kB`);
    }
    await close();
  }
  console.log(`${(total / 1000).toFixed(0)} kB in all`);
} finally {
  browser?.close();
  await server.close();
  await pause(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
