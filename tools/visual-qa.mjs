// Automated Visual QA ("AI Eyes") screenshot harness for Full Reheat.
// Captures a deterministic matrix of key views from the built dist/ bundle in headless Chrome,
// fails on any runtime/WebGL/console error, and prints absolute PNG paths for direct visual inspection.
//
// Usage:
//   npm run build && npm run visual-qa                  # capture full visual-QA matrix into ./shots/visual-qa
//   node tools/visual-qa.mjs 03-cockpit-rain            # capture a single named preset
//   CHROME=/path/to/chrome npm run visual-qa            # override Chrome/Chromium binary path

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = Number(process.env.QA_PORT ?? 4174);
const OUT_DIR = resolve(process.env.QA_DIR ?? 'shots/visual-qa');
const W = Number(process.env.SHOT_W ?? 1280);
const H = Number(process.env.SHOT_H ?? 720);

function detectChrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error(`No Chrome/Chromium binary found. Set CHROME=/path/to/chrome and re-run.`);
}

const MATRIX = [
  { name: '01-keflavik-ramp', query: 'menu=0&world=0&paused=1&cam=orbit&yaw=38&pitch=14&dist=44&weather=fair&tod=morning' },
  { name: '02-cockpit-clear', query: 'menu=0&world=0&demo=takeoff&skip=24&paused=1&cam=cockpit&weather=fair&tod=morning' },
  { name: '03-cockpit-rain', query: 'menu=0&world=0&demo=takeoff&skip=22&paused=1&cam=cockpit&weather=storm&tod=afternoon' },
  { name: '04-flight-exterior', query: 'menu=0&world=0&demo=takeoff&skip=36&paused=1&cam=orbit&yaw=-55&pitch=10&dist=50&weather=showers&tod=dusk' },
  { name: '05-tower-view', query: 'menu=0&world=0&demo=takeoff&skip=14&paused=1&cam=tower&weather=fair&tod=morning' },
  { name: '06-clouds-high', query: 'menu=0&world=0&at=keflavik&alt=6500&paused=1&cam=orbit&yaw=28&pitch=6&dist=54&weather=showers&tod=morning&gfx=high' },
];

function waitForServer(url, ms = 20000) {
  const t0 = Date.now();
  return new Promise((res, rej) => {
    const tick = async () => {
      try { const r = await fetch(url); if (r.ok) return res(); } catch {}
      if (Date.now() - t0 > ms) return rej(new Error(`Preview server did not respond at ${url}`));
      setTimeout(tick, 250);
    };
    tick();
  });
}

const filter = process.argv[2];
const jobs = filter ? MATRIX.filter((j) => j.name.includes(filter)) : MATRIX;
if (jobs.length === 0) {
  console.error(`No visual-qa preset matched "${filter}". Available: ${MATRIX.map((m) => m.name).join(', ')}`);
  process.exit(1);
}

const chromePath = detectChrome();
mkdirSync(OUT_DIR, { recursive: true });

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', 'dist'], {
  stdio: 'ignore',
  detached: true,
});

let exitCode = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: 'new',
    args: process.env.QA_METAL === '1'
      ? [
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=metal',
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        `--window-size=${W},${H}`,
      ]
      : [
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--enable-webgl',
        `--window-size=${W},${H}`,
      ],
    defaultViewport: { width: W, height: H },
  });

  for (const job of jobs) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`http://localhost:${PORT}/?pr=1&${job.query}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
    await new Promise((r) => setTimeout(r, 1200));

    const outPath = resolve(OUT_DIR, `${job.name}.png`);
    await page.screenshot({ path: outPath });
    const state = await page.evaluate(() => {
      const s = window.__sf2.state();
      return { t: +s.time.toFixed(1), cas: +s.data.cas.toFixed(1), agl: +s.data.altitudeAgl.toFixed(1), crashed: s.crashed };
    });
    console.log(`[visual-qa] ${job.name} -> ${outPath} ${JSON.stringify(state)} ${errors.length ? `ERRORS: ${errors.slice(0, 3).join(' | ')}` : 'OK'}`);
    if (errors.length) exitCode = 1;
    await page.close();
  }
  await browser.close();
} catch (err) {
  console.error('[visual-qa] fatal:', err);
  exitCode = 1;
} finally {
  try { process.kill(-server.pid); } catch { server.kill(); }
}
process.exit(exitCode);
