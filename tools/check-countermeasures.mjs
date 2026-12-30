// CM1 check in headless Chrome: flares (X) and chaff (C) from the TSR-2, the Bear's crew answering a Sidewinder with flares, and in the
// sensor check (Alt+S) a flare pulling the ground heat-seeker off and chaff pulling the test radar off while flying across its beam.
//   npm run build && node tools/check-countermeasures.mjs      (pictures in ./shots/cm-*.png)
// This machine has no GPU: pictures are right, frame rates are meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4177;
const OUT = process.env.SHOT_DIR ?? 'shots';
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const fails = [];
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) fails.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await sleep(200);
  }
  throw new Error('preview server did not start');
}

try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/world\/|404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  };

  // ---- 1. The TSR-2 drops flares and chaff ----
  let page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=5000&weather=fair&target=tu-95@10000&cam=chase&seed=7`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const left0 = await page.evaluate(() => window.__sf2.combat().countermeasuresLeft());
  check(left0.flare === 30 && left0.chaff === 60, `the TSR-2 starts with 30 flares and 60 chaff (${JSON.stringify(left0)})`);
  await page.focus('canvas');
  for (let i = 0; i < 4; i++) { await page.keyboard.press('x'); await sleep(180); }
  await sleep(250);
  const f = await page.evaluate(() => { const e = window.__sf2.combat(); return { left: e.countermeasuresLeft(), flares: e.b.decoys.filter((d) => d.kind === 'flare' && d.ownerId === 'me').length }; });
  check(f.left.flare === 26 && f.flares >= 3, `X drops flares: ${f.left.flare} left, ${f.flares} burning`);
  await page.screenshot({ path: `${OUT}/cm-flares-chase.png` });
  await page.keyboard.press('F6'); // orbit view, from the side
  await sleep(400);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('x'); await sleep(180); }
  await sleep(600);
  await page.screenshot({ path: `${OUT}/cm-flares-side.png` });
  for (let i = 0; i < 3; i++) { await page.keyboard.press('c'); await sleep(120); }
  await sleep(900);
  const c = await page.evaluate(() => { const e = window.__sf2.combat(); return { left: e.countermeasuresLeft(), chaff: e.b.decoys.filter((d) => d.kind === 'chaff').length }; });
  check(c.left.chaff === 57 && c.chaff === 3, `C drops chaff: ${c.left.chaff} left, ${c.chaff} clouds`);
  await page.screenshot({ path: `${OUT}/cm-chaff.png` });
  await page.keyboard.press('F5');
  await page.close();

  // ---- 2. The Bear's crew answers a Sidewinder ----
  page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=5000&weather=fair&target=tu-95@10000&cam=chase&seed=7`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  await page.evaluate(() => {
    const api = window.__sf2;
    const s = api.state();
    const t = api.combat().targets[0].entity;
    const sp = Math.hypot(t.vel.x, t.vel.y);
    const ux = t.vel.x / sp, uy = t.vel.y / sp;
    s.pos = { x: t.pos.x - ux * 3000, y: t.pos.y - uy * 3000, z: t.pos.z - 60 };
    s.vel = { x: ux * 230, y: uy * 230, z: 0 };
    s.q = { ...t.q };
    s.omega = { x: 0, y: 0, z: 0 };
  });
  await page.focus('canvas');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('t');
  await page.waitForFunction(() => { const r = window.__sf2.combat().rail; return r && r.state.mode === 'tracking'; }, { timeout: 30000 }).catch(() => undefined);
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.keyboard.down('Shift');
  await page.keyboard.press('F9');
  await page.keyboard.up('Shift');
  const t0 = Date.now();
  let bearFlares = 0;
  let shot = false;
  let fooled = null;
  let toast = '';
  while (Date.now() - t0 < 60000) {
    const st = await page.evaluate(() => {
      const e = window.__sf2.combat();
      const m = e.missiles[0];
      return { n: e.missiles.length, bf: e.b.decoys.filter((d) => d.kind === 'flare' && d.ownerId !== 'me').length, fooled: m ? m.fooledBy : null, toast: document.getElementById('h-toast')?.textContent ?? '' };
    });
    if (st.toast && /crew/.test(st.toast)) toast = st.toast;
    fooled = st.fooled ?? fooled;
    if (st.bf > bearFlares) bearFlares = st.bf;
    if (st.bf >= 2 && !shot) {
      await sleep(400);
      await page.screenshot({ path: `${OUT}/cm-bear-flares.png` });
      shot = true;
    }
    if (st.n === 0) break;
    await sleep(120);
  }
  check(bearFlares > 0, `the Bear's crew saw the missile and dropped flares (up to ${bearFlares} burning at once)${toast ? `; HUD: "${toast}"` : ''}`);
  check(fooled === 'flare' || fooled === null, `the missile's seeker ${fooled ? `went for a ${fooled}` : 'stayed on the Bear'}`);
  await page.close();

  // ---- 3. The sensor check: the ground heat-seeker and a flare, the radar and chaff ----
  page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=1500&weather=fair&cam=chase&sensors=1&seed=7`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  // 3 km from the ground heat-seeker, 600 m up, flying straight away from it.
  const setup = await page.evaluate(() => {
    const api = window.__sf2;
    const b = api.battle();
    const g = b.sensors.find((u) => u.id === 'test-ground-heat');
    const s = api.state();
    const bearing = 0.5; // radians east of north, away from the tower
    const ux = Math.sin(bearing), uy = Math.cos(bearing);
    s.pos = { x: g.fixedPos.x + ux * 3000, y: g.fixedPos.y + uy * 3000, z: g.fixedPos.z + 600 };
    s.vel = { x: ux * 220, y: uy * 220, z: 0 };
    s.q = api.attitude(bearing, 0, 0);
    s.omega = { x: 0, y: 0, z: 0 };
    return { ok: !!g };
  });
  check(setup.ok, 'the sensor check has a ground heat-seeker');
  await page.waitForFunction(() => window.__sf2.battle().sensors.find((u) => u.id === 'test-ground-heat').state.mode === 'tracking', { timeout: 20000 }).catch(() => undefined);
  const g1 = await page.evaluate(() => { const u = window.__sf2.battle().sensors.find((x) => x.id === 'test-ground-heat'); return { mode: u.state.mode, snr: u.state.snr, why: u.last && u.last.obs.blocked }; });
  check(g1.mode === 'tracking', `the ground heat-seeker locks on to the jet flying away (${g1.mode}, signal ${g1.snr.toFixed(1)}${g1.why ? ', ' + g1.why : ''})`);
  await page.focus('canvas');
  await page.keyboard.press('x');
  await page.waitForFunction(() => window.__sf2.battle().sensors.find((u) => u.id === 'test-ground-heat').state.mode === 'decoyed', { timeout: 5000 }).catch(() => undefined);
  const g2 = await page.evaluate(() => { const u = window.__sf2.battle().sensors.find((x) => x.id === 'test-ground-heat'); return { mode: u.state.mode, reason: u.state.reason, on: u.state.trackedId }; });
  check(g2.mode === 'decoyed' && g2.reason === 'flare', `one flare pulls it off (${g2.mode}, ${g2.reason}, on ${g2.on})`);
  await sleep(300);
  await page.screenshot({ path: `${OUT}/cm-sensor-heat-decoyed.png` });
  const panel = await page.evaluate(() => document.getElementById('sensorpanel').textContent);
  check(/Ground heat-seeker/.test(panel) && /DECOYED/.test(panel), 'the sensor panel shows the ground heat-seeker decoyed');

  // Across the radar's beam, 10 km out and 2,000 m up (well above its ground-echo angle), then chaff.
  await page.evaluate(() => {
    const api = window.__sf2;
    const r = api.battle().sensors.find((u) => u.id === 'test-radar');
    const s = api.state();
    s.pos = { x: r.fixedPos.x + 10000, y: r.fixedPos.y, z: 2000 };
    s.vel = { x: 0, y: 220, z: 0 };
    s.q = api.attitude(0, 0, 0);
    s.omega = { x: 0, y: 0, z: 0 };
  });
  await page.waitForFunction(() => window.__sf2.battle().sensors.find((u) => u.id === 'test-radar').state.mode === 'tracking', { timeout: 20000 }).catch(() => undefined);
  const r1 = await page.evaluate(() => window.__sf2.battle().sensors.find((u) => u.id === 'test-radar').state.mode);
  check(r1 === 'tracking', `the test radar tracks the jet flying across its beam (${r1})`);
  for (let i = 0; i < 6; i++) { await page.keyboard.press('c'); await sleep(60); }
  await page.waitForFunction(() => window.__sf2.battle().sensors.find((u) => u.id === 'test-radar').state.mode === 'decoyed', { timeout: 6000 }).catch(() => undefined);
  const r2 = await page.evaluate(() => { const u = window.__sf2.battle().sensors.find((x) => x.id === 'test-radar'); return { mode: u.state.mode, reason: u.state.reason, jet: u.last && u.last.obs.blocked }; });
  check(r2.mode === 'decoyed' && r2.reason === 'chaff', `chaff pulls the radar off (${r2.mode}, ${r2.reason}; the jet is now ${r2.jet ?? 'still seen'})`);
  await sleep(300);
  await page.screenshot({ path: `${OUT}/cm-sensor-radar-chaff.png` });
  await page.close();

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await browser.close();
} catch (e) {
  console.error(e);
  fails.push(String(e));
} finally {
  server.kill();
}
console.log(fails.length ? `${fails.length} check(s) failed` : 'all checks passed');
process.exit(fails.length ? 1 : 0);
