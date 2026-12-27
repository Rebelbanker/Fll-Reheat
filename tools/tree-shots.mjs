// Pictures of a wood before and after a stick of bombs (worldTrees.ts, world/treeFall.ts).
//   npm run build && node tools/tree-shots.mjs /tmp/out ["gfx=high&..."]      E and N choose another wood, DIST another build
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const [out = 'shots/trees', extra = 'gfx=high'] = process.argv.slice(2);
const PORT = Number(process.env.PORT ?? 4183);
const at = { x: Number(process.env.E ?? 42900), y: Number(process.env.N ?? 75500) };
mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.DIST ?? 'dist'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await wait(300); }
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: process.env.REAL_GPU ? false : 'new', protocolTimeout: 240000,
    args: process.env.REAL_GPU ? ['--window-size=1920,1080'] : ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    defaultViewport: process.env.REAL_GPU ? null : { width: 960, height: 540 },
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('error', String(e)));
  await page.goto(`http://localhost:${PORT}/?menu=0&hud=0&weather=clear&synoptic=0&${extra}&vista=${at.x},${at.y - 150},250,0,-25`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const ground = await page.evaluate((p) => window.__sf2.groundAt(p.x, p.y), at);
  const views = { over: [0, -130, 110, 0, -40], low: [0, -75, 22, 0, -14], close: [10, -30, 16, 10, -28] };
  const shoot = async (when) => {
    for (const [name, [dx, dy, up, h, p]] of Object.entries(views)) {
      if (process.env.VIEW && process.env.VIEW !== name) continue;
      await page.evaluate((v) => window.__sf2.setVista(v), [at.x + dx, at.y + dy, ground + up, h, p]);
      await wait(Number(process.env.SETTLE ?? 6000));
      await page.screenshot({ path: `${out}/${when}-${name}.png` });
    }
  };
  if (!process.env.ONLY_AFTER) await shoot('before');
  console.log('longest frame gap while the bombs burst (ms):', await page.evaluate(async (p) => {
    const gap = p.fast ? 6 : 1; // the software renderer draws a frame a second or so
    let worst = 0;
    let last = performance.now();
    for (let i = 0; i < (gap > 1 ? 40 : 8); i++) {
      for (const j of gap > 1 ? (i % 6 === 2 && i < 30 ? [i] : []) : i === 1 ? [2, 8, 14, 20, 26] : []) {
        window.__sf2.addCrater(p.x - 60 + j * 4.5, p.y + (j % 4) * 4, j % 12 === 2 ? 7 : 5);
      }
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
    }
    return Math.round(worst);
  }, { ...at, fast: Boolean(process.env.REAL_GPU) }));
  await shoot('after');
} finally {
  await browser?.close();
  server.kill();
}
