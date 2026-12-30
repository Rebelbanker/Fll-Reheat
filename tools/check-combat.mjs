// W3 check in headless Chrome: the quick-start Target row, then a Sidewinder shot at the Tu-95 Bear: pick the missile (Backspace) and the
// target (T), wait for the lock tone, fire (Enter), ride the missile (F9) and see it go off, then look at the damage.
//   npm run build && node tools/check-combat.mjs            (pictures in ./shots/w3-*.png)
// SF2_WORLD=<world folder> serves the real terrain (vite.config.ts). This machine has no GPU: pictures are right, frame rates are meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4176;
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

  // ---- 1. The quick-start screen has a Target row ----
  let page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1`, { waitUntil: 'load' });
  await page.waitForSelector('#mission .fly', { visible: true, timeout: 60000 });
  const cards = await page.evaluate(() => [...document.querySelectorAll('#mission [aria-label="Target"] .card .ctitle')].map((e) => e.textContent));
  check(cards.length === 5 && cards[0] === 'None' && cards.some((c) => /Tu-95 Bear, 10,000 ft/.test(c)), `the Target row: ${cards.join(' | ')}`);
  await page.evaluate(() => {
    const card = [...document.querySelectorAll('#mission [aria-label="Target"] .card')].find((c) => /10,000/.test(c.textContent));
    card.click();
  });
  const summary = await page.evaluate(() => document.querySelector('#mission .summary').textContent);
  check(/Tu-95 Bear at 10,000 ft/.test(summary), `the summary names the target ("${summary}")`);
  await page.evaluate(() => document.querySelector('#mission [aria-label="Target"]').scrollIntoView());
  await page.screenshot({ path: `${OUT}/w3-menu-target.png` });
  await page.close();

  // ---- 2. A shot at the Bear ----
  page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=5000&weather=fair&target=tu-95@10000&cam=chase&seed=7`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const start = await page.evaluate(() => {
    const t = window.__sf2.combat().targets[0];
    return { n: window.__sf2.combat().targets.length, z: t.track.z, name: t.data.name, range: window.__sf2.combat().b.range('me', t.id) };
  });
  check(start.n === 1 && Math.abs(start.z - 3048) < 1 && start.range > 20000, `a ${start.name} at ${Math.round(start.z)} m, ${(start.range / 1000).toFixed(0)} km away`);
  // Put the jet 2.5 km behind the Bear and a little below, on its heading, at 230 m/s (a check, not a flight).
  await page.evaluate(() => {
    const api = window.__sf2;
    const s = api.state();
    const t = api.combat().targets[0].entity;
    const sp = Math.hypot(t.vel.x, t.vel.y);
    const ux = t.vel.x / sp, uy = t.vel.y / sp;
    s.pos = { x: t.pos.x - ux * 2500, y: t.pos.y - uy * 2500, z: t.pos.z - 60 };
    s.vel = { x: ux * 230, y: uy * 230, z: 0 };
    s.q = { ...t.q };
    s.omega = { x: 0, y: 0, z: 0 };
  });
  await page.focus('canvas');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('t');
  await page.waitForFunction(() => { const r = window.__sf2.combat().rail; return r && r.state.mode === 'tracking'; }, { timeout: 30000 }).catch(() => undefined);
  const lock = await page.evaluate(() => { const e = window.__sf2.combat(); return { sel: e.selected, mode: e.rail && e.rail.state.mode, tgt: e.designatedId }; });
  check(lock.sel === 'aim-9l' && lock.tgt && lock.mode === 'tracking', `Sidewinder picked, target picked, seeker ${lock.mode}`);
  await sleep(500);
  await page.screenshot({ path: `${OUT}/w3-locked.png` });
  await page.keyboard.press('Enter');
  await sleep(1200);
  const inFlight = await page.evaluate(() => { const e = window.__sf2.combat(); return { n: e.missiles.length, left: e.stores.filter((c) => c.weapon.id === 'aim-9l').length, mass: window.__sf2.state().fuelKg }; });
  check(inFlight.n === 1 && inFlight.left === 1, `one missile in flight, one left on the rails (${JSON.stringify(inFlight)})`);
  await page.screenshot({ path: `${OUT}/w3-missile-away.png` });
  await page.keyboard.press('F9');
  await sleep(700);
  const cam = await page.evaluate(() => window.__sf2.weaponCam());
  check(cam && cam.look === 'weapon', `F9 rides with the missile (${JSON.stringify(cam)})`);
  await page.screenshot({ path: `${OUT}/w3-weapon-camera.png` });
  const t0 = Date.now();
  let done = null;
  let fooled = null;
  while (Date.now() - t0 < 90000) {
    done = await page.evaluate(() => { const e = window.__sf2.combat(); return e.missiles.length === 0 ? { dmg: e.targets[0].damage, fall: !!e.targets[0].fall } : null; });
    if (done) break;
    fooled = (await page.evaluate(() => { const m = window.__sf2.combat().missiles[0]; return m ? m.fooledBy : null; })) ?? fooled;
    await sleep(150);
  }
  await sleep(250);
  await page.screenshot({ path: `${OUT}/w3-burst.png` });
  const parts = done ? Object.entries(done.dmg.parts).filter(([, p]) => p.hp < p.maxHp).map(([k, p]) => `${k} ${Math.round((100 * Math.max(0, p.hp)) / p.maxHp)}%`) : [];
  // Since build CM1 the Bear's crew may see the missile and drop flares: either outcome is right, as long as it is one of them.
  check(!!done && (parts.length > 0 || fooled === 'flare'), parts.length > 0
    ? `the missile went off and damaged the Bear: ${parts.slice(0, 8).join(', ')}${done && done.fall ? ' (going down)' : ''}`
    : `the missile went for one of the Bear's flares (${fooled})`);
  await sleep(3500);
  const back = await page.evaluate(() => window.__sf2.weaponCam());
  check(back === null, 'the camera comes back after the burst');
  await page.screenshot({ path: `${OUT}/w3-after.png` });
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
