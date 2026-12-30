// W0 check in headless Chrome: the quick-start screen's loadout row, flying with a loadout, and the sensor check (Alt+S) in the open and with
// the jet low behind the hills east of Keflavik.
//   npm run build && node tools/check-sensors.mjs        (pictures in ./shots/w0-*.png)
// This machine has no GPU, so Chrome draws with a software renderer: pictures are right, frame rates are meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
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

  // ---- 1. The quick-start screen: a Loadout row; pick "Bay strike"; fly ----
  let page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1`, { waitUntil: 'load' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => { const b = document.querySelector('#mission .fly'); return b && !b.disabled; }, { timeout: 180000 });
  const cards = await page.$$eval('#mission [aria-label="Loadout"] .card', (bs) => bs.map((b) => ({ text: b.textContent, disabled: b.disabled, on: b.classList.contains('on') })));
  check(cards.length === 7, `seven loadout cards (got ${cards.length})`);
  check(cards.filter((c) => c.disabled).length === 4, 'four greyed (coming in W1, W2, W4, W5)');
  check(cards[0]?.on === true && /Wingtip Sidewinders/.test(cards[0].text) && /Adds 191 kg/.test(cards[0].text), 'default: Wingtip Sidewinders, adds 191 kg');
  await page.evaluate(() => document.querySelector('#mission [aria-label="Loadout"]').scrollIntoView({ block: 'center' }));
  await sleep(300);
  await page.screenshot({ path: `${OUT}/w0-menu-loadouts.png` });
  const bay = (await page.$$('#mission [aria-label="Loadout"] .card'))[2];
  await bay.click();
  const summary = await page.$eval('#mission .summary', (e) => e.textContent);
  check(/Bay strike/.test(summary), `summary names the loadout ("${summary}")`);
  await page.click('#mission .fly');
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  await sleep(800);
  const lo = await page.evaluate(() => ({ ...window.__sf2.loadout, mass: window.__sf2.state().data.massKg, url: location.search }));
  check(lo.id === 'strike-bay' && Math.abs(lo.massKg - 2914.6) < 0.5, `flying the bay strike loadout (+${lo.massKg.toFixed(1)} kg, total ${lo.mass.toFixed(0)} kg)`);
  await page.screenshot({ path: `${OUT}/w0-runway-strike.png` });
  await page.close();

  // ---- 2. The sensor check in the open: air start over Keflavik, fair weather ----
  page = await browser.newPage();
  watch(page);
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=5000&weather=fair&sensors=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  await page.waitForFunction(() => window.__sf2.state().time > 3, { timeout: 120000 });
  const open = await page.evaluate(() => {
    const b = window.__sf2.battle();
    return { radar: b.sensors[0].state.mode, seeker: b.sensors[1].state.mode, seekerWhy: b.sensors[1].state.reason, panel: document.getElementById('sensorpanel').innerText, hidden: document.getElementById('sensorpanel').hidden };
  });
  check(!open.hidden && /SENSOR CHECK/.test(open.panel), 'the sensor panel shows');
  // Which ground the lines of sight use: the real world folder (dist/world, copied in, not linked) or the small built-in terrain.
  console.log(`      terrain: ${(await page.evaluate(() => window.__sf2.stats().terrain)) ? 'the world folder' : 'the built-in Keflavik terrain (no dist/world)'}`);
  check(open.radar === 'tracking', `the test radar tracks the jet over the field (${open.radar})`);
  console.log(open.panel.split('\n').map((l) => '      ' + l).join('\n'));
  await page.screenshot({ path: `${OUT}/w0-sensors-open.png` });
  // Alt+S hides it, and again shows it.
  await page.keyboard.down('Alt'); await page.keyboard.press('KeyS'); await page.keyboard.up('Alt');
  await sleep(300);
  check(await page.evaluate(() => window.__sf2.battle() === null && document.getElementById('sensorpanel').hidden), 'Alt+S turns the check off');
  await page.keyboard.down('Alt'); await page.keyboard.press('KeyS'); await page.keyboard.up('Alt');
  await sleep(300);
  check(await page.evaluate(() => window.__sf2.battle() !== null), 'Alt+S turns it back on');

  // ---- 3. Low behind the hills east-south-east of the field: the radar loses the jet to the ground ----
  // Where to put the jet: 12.5 km out on a bearing of 105 degrees from the test radar, 60 m above the ground (the hills there hide it).
  const behind = await page.evaluate(() => {
    const api = window.__sf2;
    const site = api.battle().sensors[0].fixedPos;
    const brg = (105 * Math.PI) / 180;
    const x = site.x + Math.sin(brg) * 12500;
    const y = site.y + Math.cos(brg) * 12500;
    return { x, y, ground: api.groundAt(x, y) };
  });
  // A fresh air start, then the jet moved there, level, heading back towards the field at 190 m/s.
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=1500&weather=fair&sensors=1&cam=chase`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const hid = await page.evaluate(async (p) => {
    const api = window.__sf2;
    const s = api.state();
    const brg = (105 * Math.PI) / 180;
    const hdg = brg + Math.PI; // towards the field
    // Body-to-world rotation for level flight on a heading (the sim's attitudeFromEuler(heading, 0, 0)).
    const h = hdg;
    const fx = { x: Math.sin(h), y: Math.cos(h), z: 0 };
    const ry = { x: Math.cos(h), y: -Math.sin(h), z: 0 };
    const dz = { x: 0, y: 0, z: -1 };
    const m = [[fx.x, ry.x, dz.x], [fx.y, ry.y, dz.y], [fx.z, ry.z, dz.z]];
    const tr = m[0][0] + m[1][1] + m[2][2];
    let q;
    if (tr > 0) { const k = Math.sqrt(tr + 1) * 2; q = { w: 0.25 * k, x: (m[2][1] - m[1][2]) / k, y: (m[0][2] - m[2][0]) / k, z: (m[1][0] - m[0][1]) / k }; }
    else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const k = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; q = { w: (m[2][1] - m[1][2]) / k, x: 0.25 * k, y: (m[0][1] + m[1][0]) / k, z: (m[0][2] + m[2][0]) / k }; }
    else if (m[1][1] > m[2][2]) { const k = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; q = { w: (m[0][2] - m[2][0]) / k, x: (m[0][1] + m[1][0]) / k, y: 0.25 * k, z: (m[1][2] + m[2][1]) / k }; }
    else { const k = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; q = { w: (m[1][0] - m[0][1]) / k, x: (m[0][2] + m[2][0]) / k, y: (m[1][2] + m[2][1]) / k, z: 0.25 * k }; }
    s.pos = { x: p.x, y: p.y, z: Math.max(p.ground, 0) + 60 };
    s.q = q;
    s.vel = { x: fx.x * 190, y: fx.y * 190, z: 0 };
    s.omega = { x: 0, y: 0, z: 0 };
    api.sensorCheck(false);
    api.sensorCheck(true);
    // With the real world folder the new tiles have to stream in first; wait until the radar has looked at least once more (up to 20 s).
    const t0 = api.state().time;
    for (let i = 0; i < 80 && !(api.battle().sensors[0].last && api.state().time > t0 + 2); i++) await new Promise((r) => setTimeout(r, 250));
    const b = api.battle();
    return { mode: b.sensors[0].state.mode, reason: b.sensors[0].state.reason, los: b.sensors[0].last && b.sensors[0].last.los, panel: document.getElementById('sensorpanel').innerText, agl: api.state().data.altitudeAgl };
  }, behind);
  console.log(hid.panel.split('\n').map((l) => '      ' + l).join('\n'));
  check(['memory', 'lost', 'search'].includes(hid.mode) && hid.los && !hid.los.clear && /hidden by the ground|below the horizon/.test(hid.panel), `low behind the hills the radar loses the jet (${hid.mode}, ${hid.los && hid.los.blockedBy}, ${Math.round(hid.agl)} m above the ground)`);
  await page.screenshot({ path: `${OUT}/w0-sensors-behind-hills.png` });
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
