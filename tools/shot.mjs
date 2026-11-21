// Takes screenshots of the built game in headless Chrome so a change can be judged by looking at it.
//   npm run build && node tools/shot.mjs                 -> a standard set into ./shots
//   node tools/shot.mjs name "demo=takeoff&skip=20"      -> one shot with chosen URL parameters
//   SHOT_KEYS=KeyH node tools/shot.mjs name "paused=1"   -> press keys first (comma-separated, e.g. Alt+KeyT)
// This machine has no GPU, so Chrome draws with a software renderer: pictures are right, frame rates are meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4173;
const OUT = process.env.SHOT_DIR ?? 'shots';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const W = Number(process.env.SHOT_W ?? 1280);
const H = Number(process.env.SHOT_H ?? 720);

const STANDARD = [
  ['01-parked-chase', 'paused=1'],
  ['02-takeoff-roll', 'demo=takeoff&skip=11&paused=1'],
  ['03-liftoff', 'demo=takeoff&skip=17.6&paused=1&yaw=40&pitch=8&dist=40'],
  ['04-climb-orbit', 'demo=takeoff&skip=38&paused=1&cam=orbit&yaw=-70&pitch=12&dist=55'],
  ['05-tower', 'demo=takeoff&skip=15&paused=1&cam=tower'],
  ['06-high-hud-off', 'demo=takeoff&skip=70&paused=1&hud=0&yaw=25&pitch=10&dist=60'],
  ['07-model-closeup', 'paused=1&hud=0&cam=orbit&yaw=35&pitch=14&dist=42'],
];

function waitForServer(url, ms = 20000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try { const r = await fetch(url); if (r.ok) return resolve(); } catch {}
      if (Date.now() - t0 > ms) return reject(new Error('preview server did not start'));
      setTimeout(tick, 300);
    };
    tick();
  });
}

const jobs = process.argv[2] ? [[process.argv[2], process.argv[3] ?? '']] : STANDARD;
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore', detached: true });
let code = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
    defaultViewport: { width: W, height: H },
  });
  for (const [name, query] of jobs) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    // The quick-start screen is skipped (menu=0) unless the query itself says otherwise.
    const withMenu = /(^|&)menu=/.test(query) ? query : `menu=0&${query}`;
    await page.goto(`http://localhost:${PORT}/?pr=1&${withMenu}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
    await new Promise((r) => setTimeout(r, 1500));
    const info = await page.evaluate(() => { const s = window.__sf2.state(); return { t: +s.time.toFixed(1), cas: +s.data.cas.toFixed(1), agl: +s.data.altitudeAgl.toFixed(1), crashed: s.crashed }; });
    // SHOT_KEYS="KeyH,Alt+KeyT" presses keys (Puppeteer names: Alt, Shift, Control) before the picture, to check key handling.
    const presses = process.env.SHOT_KEYS ? process.env.SHOT_KEYS.split(',') : [];
    for (const combo of presses) {
      const parts = combo.split('+');
      const key = parts.pop();
      for (const m of parts) await page.keyboard.down(m);
      await page.keyboard.press(key);
      for (const m of [...parts].reverse()) await page.keyboard.up(m);
    }
    // SHOT_EVAL="__sf2.advance(2)" runs a line of script in the page after the key presses (for example to let the bay doors open while paused).
    if (process.env.SHOT_EVAL) await page.evaluate(process.env.SHOT_EVAL);
    if (presses.length || process.env.SHOT_EVAL) await new Promise((r) => setTimeout(r, 500));
    await page.screenshot({ path: `${OUT}/${name}.png` });
    // SHOT_PRINT="__sf2.tod()" prints what a line of script in the page returns (as JSON), to check a number next to the picture.
    if (process.env.SHOT_PRINT) console.log('  print:', JSON.stringify(await page.evaluate(process.env.SHOT_PRINT)));
    // How much was drawn (draw calls, triangles) and what the world streamer is doing. With a world folder only.
    const stats = await page.evaluate(() => window.__sf2.stats());
    const world = stats.terrain ? ` calls=${stats.calls} tris=${stats.triangles} tiles=${stats.terrain.tilesVisible} photos=${stats.terrain.detailPhotos} bldg=${stats.buildings.instancesVisible}/${stats.buildings.batchesVisible}b trees=${stats.trees ? stats.trees.trees + "/" + stats.trees.drawn + "d/" + Math.round(stats.trees.triangles / 1000) + "kt" : "-"} roads=${stats.roads ? stats.roads.tiles + "t/" + stats.roads.meshes + "m/" + stats.roads.triangles + "tri" : "-"}${stats.problems.length ? ' missing=' + stats.problems.length : ''}` : '';
    console.log(name, JSON.stringify(info) + world, errors.length ? 'ERRORS: ' + errors.slice(0, 3).join(' | ') : 'ok');
    if (errors.length) code = 1;
    await page.close();
  }
  await browser.close();
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  // The preview server is a grandchild of npx; kill the whole group, or it stays on the port and the next run silently serves the old build.
  try { process.kill(-server.pid); } catch { server.kill(); }
}
process.exit(code);
