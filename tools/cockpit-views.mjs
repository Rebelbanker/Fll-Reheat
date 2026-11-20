// Pictures of the cockpit from chosen head angles, taken from the built game in headless Chrome.
//   npm run build && node tools/cockpit-views.mjs [out-prefix] [extra URL options]
// Each view is [name, yaw (degrees right), pitch (degrees up), field of view]. VIEWS=front,left picks some.
// SKIP=seconds flies the demo take-off that long first (with demo=takeoff in the options) so the controls are moving.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 4174;
const prefix = process.argv[2] ?? 'shots/cockpit';
const extra = process.argv[3] ?? '';
const W = Number(process.env.SHOT_W ?? 1280);
const H = Number(process.env.SHOT_H ?? 720);
const VIEWS = [
  ['front', 0, -11, 68],
  ['wide', 0, -19, 90],
  ['hud', 0, -1.5, 34],
  ['panel', 0, -32, 62],
  ['down', 0, -55, 80],
  ['console-left', -32, -52, 70],
  ['landing', -35, -44, 26],
  ['console-right', 32, -52, 70],
  ['left', -70, -25, 80],
  ['right', 70, -25, 80],
  ['back-left', -140, -5, 80],
  ['back-right', 140, -5, 80],
  ['up', 0, 50, 80],
];
const only = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
mkdirSync(dirname(prefix), { recursive: true });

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

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
let code = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
    defaultViewport: { width: W, height: H },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&cam=cockpit&${extra}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  // Let the displays and the moving map fill in.
  await page.waitForFunction('window.__sf2.frames > 60', { timeout: 180000 });
  for (const [name, yaw, pitch, fov] of VIEWS.filter((v) => !only || only.includes(v[0]))) {
    await page.evaluate((yaw, pitch, fov) => {
      const c = window.__sf2.cockpit;
      c.baseYaw = yaw; c.basePitch = pitch; c.yaw = yaw; c.pitch = pitch; c.fov = fov;
    }, yaw, pitch, fov);
    const f0 = await page.evaluate(() => window.__sf2.frames);
    await page.waitForFunction((f) => window.__sf2.frames > f + 6, { timeout: 120000 }, f0);
    const png = await page.screenshot({ encoding: 'base64' });
    writeFileSync(`${prefix}-${name}.png`, Buffer.from(png, 'base64'));
    console.log('saved', `${prefix}-${name}.png`);
  }
  const stats = await page.evaluate(() => window.__sf2.stats());
  console.log('draw calls', stats.calls, 'triangles', stats.triangles, 'textures', stats.textures);
  if (errors.length) { console.log('ERRORS:', errors.join(' | ')); code = errors.some((e) => !/404/.test(e)) ? 1 : 0; }
  await browser.close();
} finally {
  server.kill();
}
process.exit(code);
