// Air effects check in headless Chrome: contrails at 30,000 ft (and none low down), wingtip vapour in a hard turn, the vapour cone near Mach 1,
// tyre smoke at touchdown, each looked at on its own by forcing the conditions (the real flight would take a long time to get there).
//   npm run build && node tools/check-air.mjs      (pictures in ./shots/air-*.png)
// This machine has no GPU: pictures are right, frame rates are meaningless (so the flights are run with a time warp).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4191;
const OUT = process.env.SHOT_DIR ?? 'shots';
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore', detached: true });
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
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,720'],
    defaultViewport: { width: 1280, height: 720 },
  });
  const errors = [];
  const open = async (query) => {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&${query}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
    return page;
  };
  const ownTrail = (page) => page.evaluate(() => window.__sf2.contrails.field.outlook('me')?.strength ?? 0);
  const shown = (page) => page.evaluate(() => window.__sf2.airfx());

  // 1. A trail at 30,000 ft in damp air.
  let page = await open('at=keflavik&alt=30000&weather=fair&warp=8&hud=0&cam=orbit&yaw=100&pitch=5&dist=230&fov=60');
  await sleep(14000);
  let trail = await ownTrail(page);
  check(trail > 0.3, `a trail forms at 30,000 ft (strength ${trail.toFixed(2)})`);
  await page.screenshot({ path: `${OUT}/air-contrail.png` });
  await page.close();

  // 2. None low down.
  page = await open('at=keflavik&alt=1500&weather=overcast&warp=8&hud=0&cam=orbit&yaw=120&pitch=8&dist=60');
  await sleep(5000);
  trail = await ownTrail(page);
  check(trail === 0, 'no trail at 1,500 ft');
  await page.close();

  // 3. Wingtip vapour in a hard turn, in damp air.
  page = await open('at=keflavik&alt=5000&weather=fair&warp=4&hud=0&cam=orbit&yaw=130&pitch=-8&dist=60&fov=60');
  await page.evaluate(() => window.__sf2.airfx.setDebug({ nz: 5.5, humidity: 0.95 }));
  await sleep(9000);
  let a = await shown(page);
  check(a.vortex > 0.5, `vapour streams from the wingtips at 5.5 g in damp air (${a.vortex.toFixed(2)})`);
  await page.screenshot({ path: `${OUT}/air-vortex.png` });
  await page.close();

  // 4. The cone round the tail at Mach 1.
  page = await open('at=keflavik&alt=1500&weather=fair&paused=1&hud=0&cam=orbit&yaw=140&pitch=-4&dist=34&fov=55');
  await page.evaluate(() => window.__sf2.airfx.setDebug({ mach: 0.98, humidity: 0.95 }));
  await sleep(4000);
  a = await shown(page);
  check(a.cone > 0.5, `a cloud forms round the tail at Mach 0.98 (${a.cone.toFixed(2)})`);
  await page.screenshot({ path: `${OUT}/air-cone.png` });
  await page.evaluate(() => window.__sf2.airfx.setDebug({ mach: 0.5, humidity: 0.95 }));
  await sleep(7000);
  a = await shown(page);
  check(a.cone < 0.08, `and it is gone at Mach 0.5 (${a.cone.toFixed(2)})`);
  await page.close();

  // 5. Tyre smoke at a fast touchdown (forced: the jet is in the air, so the smoke is laid across the sky, which shows its look).
  page = await open('at=keflavik&alt=1500&weather=fair&warp=4&hud=0&cam=orbit&yaw=165&pitch=3&dist=75&fov=60');
  await page.evaluate(() => window.__sf2.airfx.setDebug({ contact: true, groundSpeed: 80 }));
  await sleep(2500);
  a = await shown(page);
  check(a.tyre > 0.2, `the wheels smoke at an 80 m/s touchdown (${a.tyre.toFixed(2)})`);
  await page.screenshot({ path: `${OUT}/air-tyre.png` });
  await page.close();

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await browser.close();
} catch (e) {
  console.error(e);
  fails.push('crashed');
} finally {
  try { process.kill(-server.pid); } catch { server.kill(); }
}
console.log(fails.length ? `${fails.length} check(s) failed` : 'all checks passed');
process.exit(fails.length ? 1 : 0);
