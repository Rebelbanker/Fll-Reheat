// Clicks and key presses through the cockpit view in headless Chrome, on the built game, and checks that each does what
// it should: F1 enters the cockpit, Numpad 4 turns the head left, Numpad . hides the cockpit (HUD only), a click on a
// display button changes its page, a click on the gear lever moves the gear, F5 goes back outside.
//   npm run build && node tools/check-cockpit.mjs
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
const W = 1280;
const H = 720;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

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

const frames = (page, n) => page.evaluate((n) => new Promise((r) => { const f0 = window.__sf2.frames; const t = () => (window.__sf2.frames >= f0 + n ? r() : requestAnimationFrame(t)); t(); }), n);

/** Screen position of a point given in a cockpit click target's own frame. */
async function screenOf(page, pickIndex, local) {
  return page.evaluate((i, l) => {
    const c = window.__sf2.cockpit;
    const pick = c.build.pickables[i];
    const v = pick.localToWorld(new pick.position.constructor(l[0], l[1], l[2]));
    v.project(c.camera);
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight };
  }, pickIndex, local);
}

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
let failed = false;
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
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  // An air start over Keflavik at 1,500 ft, so the gear lever can be tried in the air.
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=1500&weather=fair`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  await page.mouse.click(W / 2, H / 2); // focus the view (in chase view a click does nothing else)
  check('starts in the chase view', (await page.evaluate(() => window.__sf2.rig.mode)) === 'chase');

  await page.keyboard.press('F1');
  await frames(page, 3);
  check('F1 enters the cockpit', (await page.evaluate(() => window.__sf2.rig.mode)) === 'cockpit');
  const overlay = await page.evaluate(() => getComputedStyle(document.querySelector('#hud .panel')).display);
  check('the overlay readouts step aside in the cockpit', overlay === 'none', overlay);

  await page.keyboard.down('Numpad4');
  await frames(page, 25);
  const yawHeld = await page.evaluate(() => window.__sf2.cockpit.yaw);
  await page.keyboard.up('Numpad4');
  await frames(page, 25);
  const yawBack = await page.evaluate(() => window.__sf2.cockpit.yaw);
  check('holding Numpad 4 looks left, letting go looks ahead again', yawHeld < -60 && Math.abs(yawBack) < 15, `${yawHeld.toFixed(0)} then ${yawBack.toFixed(0)} degrees`);

  await page.keyboard.press('F2');
  await frames(page, 3);
  check('F2 is the wide cockpit view', (await page.evaluate(() => window.__sf2.cockpit.fov)) > 80);
  await page.keyboard.press('F1');
  await frames(page, 3);

  await page.keyboard.press('NumpadDecimal');
  await frames(page, 2);
  const hidden = await page.evaluate(() => !window.__sf2.cockpit.artVisible && window.__sf2.cockpit.build.hud.mesh.visible);
  await page.keyboard.press('NumpadDecimal');
  await frames(page, 2);
  const shown = await page.evaluate(() => window.__sf2.cockpit.artVisible);
  check('Numpad . hides the cockpit and leaves the HUD, and brings it back', hidden && shown);

  // Left display: the bottom-middle button picks HSI. Bezel 0.172 m, screen 0.128 m: buttons 0.075 m from the centre.
  const before = await page.evaluate(() => window.__sf2.cockpit.build.mfds[0].page);
  const p = await screenOf(page, 0, [0, -0.075, 0]);
  await page.mouse.click(p.x, p.y);
  await frames(page, 4);
  const after = await page.evaluate(() => window.__sf2.cockpit.build.mfds[0].page);
  check('clicking the left display\'s HSI button changes its page', before === 'ADI' && after === 'HSI', `${before} -> ${after} at ${p.x.toFixed(0)},${p.y.toFixed(0)}`);
  const p2 = await screenOf(page, 0, [-0.0435, -0.075, 0]);
  await page.mouse.click(p2.x, p2.y);
  await frames(page, 4);
  check('and the ADI button changes it back', (await page.evaluate(() => window.__sf2.cockpit.build.mfds[0].page)) === 'ADI');

  // The gear lever (click target 3) is on the left console: look down and to the left at it. The air start has the gear up.
  await page.evaluate(() => {
    const c = window.__sf2.cockpit;
    c.baseYaw = -35; c.basePitch = -44; c.yaw = -35; c.pitch = -44; c.fov = 40;
  });
  await frames(page, 6);
  const gearBefore = await page.evaluate(() => window.__sf2.state().lastInput.gearDown);
  const g = await screenOf(page, 3, [0, 0, 0]);
  await page.mouse.click(g.x, g.y);
  await frames(page, 6);
  const gearAfter = await page.evaluate(() => window.__sf2.state().lastInput.gearDown);
  check('clicking the gear lever lowers the gear', gearBefore === false && gearAfter === true, `${gearBefore} -> ${gearAfter}`);

  const s = await page.evaluate(() => window.__sf2.stats());
  check('draws the world and the cockpit in one frame', s.calls > 30, `${s.calls} draw calls, ${s.triangles} triangles, ${s.textures} textures`);

  await page.keyboard.press('F5');
  await frames(page, 3);
  check('F5 goes back to the chase view', (await page.evaluate(() => window.__sf2.rig.mode)) === 'chase');
  const overlayBack = await page.evaluate(() => getComputedStyle(document.querySelector('#hud .panel')).display);
  check('and the overlay readouts come back', overlayBack !== 'none');
  check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  server.kill();
}
failed ||= results.some((r) => !r.ok);
console.log(failed ? 'SOME CHECKS FAILED' : 'ALL CHECKS PASSED');
process.exit(failed ? 1 : 0);
