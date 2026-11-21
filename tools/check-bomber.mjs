// Flies scripted terrain-following and bombing runs in the real built game (W1), with no drawing in between, and prints what happened.
//   npm run build && node tools/check-bomber.mjs
// It uses the page's own check hooks: __sf2.advance(seconds), __sf2.tfr, __sf2.bomber() and __sf2.combat().strike. No GPU here: frame rate means nothing.
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';

const waitForServer = async (url, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(url); if (r.ok) return; } catch {}
    if (Date.now() - t0 > ms) throw new Error('preview server did not start');
    await new Promise((r) => setTimeout(r, 300));
  }
};

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore', detached: true });
let code = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
    defaultViewport: { width: 1280, height: 720 },
  });
  const open = async (query) => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(m.text()); });
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/world/index.js')) errors.push(`${r.status()} ${r.url()}`); });
    await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&paused=1&sound=0&${query}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
    return { page, errors };
  };

  // 1. Terrain following over the lava fields south of Keflavik, heading south from the range start.
  for (const [clr, label] of [[0, '200 ft'], [1, '500 ft'], [2, '1000 ft']]) {
    const { page, errors } = await open('at=range&alt=900&load=strike-full&tfr=1');
    const r = await page.evaluate(async (idx) => {
      const sf = window.__sf2;
      while (sf.tfr.clearanceIdx !== idx) sf.tfr.cycleClearance();
      const rows = [];
      let minAgl = 1e9, maxAgl = 0, minNz = 9, maxNz = -9, flyup = 0;
      for (let i = 0; i < 120; i++) {
        const o = sf.advance(0.5);
        if (i > 8) { minAgl = Math.min(minAgl, o.aglM); maxAgl = Math.max(maxAgl, o.aglM); }
        minNz = Math.min(minNz, o.nz); maxNz = Math.max(maxNz, o.nz);
        if (o.mode === 'flyup') flyup++;
        if (i % 20 === 0) rows.push({ t: +o.t.toFixed(0), cas: Math.round(o.cas), agl: Math.round(o.aglM), mode: o.mode });
        if (o.crashed) return { crashed: o.crashed, rows };
      }
      const s = sf.state();
      return { rows, minAgl: Math.round(minAgl), maxAgl: Math.round(maxAgl), nz: [+minNz.toFixed(2), +maxNz.toFixed(2)], flyupTicks: flyup, y: Math.round(s.pos.y), crashed: s.crashed };
    }, clr);
    console.log(`TFR ${label}:`, JSON.stringify(r), errors.length ? 'ERRORS ' + errors.join(' | ') : '');
    if (r.crashed || errors.length) code = 1;
    await page.close();
  }

  // 2. A bombing run on the circle: fly level at 200 m with the pipper, drop when it is over the circle's centre, then see what happened.
  {
    const { page, errors } = await open('at=range&alt=650&load=strike-full&tfr=1');
    const r = await page.evaluate(async () => {
      const sf = window.__sf2;
      const eng = sf.combat();
      sf.tfr.toggle(); // off: fly straight and level at the start height with the assist
      const st = eng.strike;
      const circle = st.ground.find((g) => g.type.scoring);
      let dropped = null;
      for (let i = 0; i < 400 && !dropped; i++) {
        sf.advance(0.1);
        const b = sf.bomber();
        if (b.pipper) {
          const d = Math.hypot(b.pipper.pos.x - circle.pos.x, b.pipper.pos.y - circle.pos.y);
          if (d < 25 || b.pipper.pos.y < circle.pos.y) { dropped = { pipperMissM: Math.round(d), heightM: Math.round(sf.state().data.altitudeAgl), speedKt: Math.round(sf.state().data.cas / 0.514444), fall: b.pipper.timeS.toFixed(1) }; eng.fireCurrent(); }
        }
      }
      sf.advance(2.0);
      const first = eng.strike.bombs.length;
      sf.advance(14);
      return { dropped, inFlightAt2s: first, craters: st.craters.map((c) => ({ x: Math.round(c.pos.x), y: Math.round(c.pos.y), miss: Math.round(Math.hypot(c.pos.x - circle.pos.x, c.pos.y - circle.pos.y)) })), alive: st.ground.filter((g) => !g.destroyed).length, crashed: sf.state().crashed, stores: eng.stores.length };
    });
    console.log('Bombing run:', JSON.stringify(r), errors.length ? 'ERRORS ' + errors.join(' | ') : '');
    if (errors.length || r.crashed) code = 1;
    await page.close();
  }
  await browser.close();
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  try { process.kill(-server.pid); } catch { server.kill(); }
}
process.exit(code);
