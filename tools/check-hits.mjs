// Puts the jet on a 3 degree approach to chosen runway ends, in the cockpit, on the built game, and reports which runway the highway in the sky
// leads to (plus a picture of each), to check that it works at every airfield and is not tied to one runway.
//   npm run build && SF2_WORLD=... node tools/check-hits.mjs [BIKF:28,BIRK:19,...]   (pictures go to $SHOT_DIR, default shots/hits)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4176;
const W = Number(process.env.SHOT_W ?? 1280);
const H = Number(process.env.SHOT_H ?? 720);
const OUT = process.env.SHOT_DIR ?? 'shots/hits';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const asked = (process.argv[2] ?? 'BIKF:28,BIKF:10,BIKF:01,BIKF:19').split(',').map((s) => s.split(':'));
const DIST_KM = Number(process.env.HITS_KM ?? 6);
const ROLL = Number(process.env.HITS_ROLL ?? 0); // degrees, to tilt the horizon across the cockpit
const EXTRA = process.env.HITS_EXTRA ?? ''; // more address options, e.g. bloom=0
const TAG = process.env.HITS_TAG ?? '';
const LAT = Number(process.env.HITS_LAT ?? 0); // metres off the centre line (positive: to the right of the course)
const UP = Number(process.env.HITS_UP ?? 0); // metres above the 3 degree path
const HUD_PNG = process.env.HITS_HUD !== '0'; // also save the head-up picture alone ($OUT/<name>-hud.png, transparent), to see the tunnel at full size
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };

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

mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore', detached: true });
let failed = false;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
    defaultViewport: { width: W, height: H },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&gfx=balanced&cam=cockpit&weather=clear&paused=1${EXTRA ? '&' + EXTRA : ''}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const total = await page.evaluate(() => window.__sf2.hitsEnds().length);
  console.log(`runway ends with an approach: ${total}`);
  for (const [apt, id] of asked) {
    // Where to sit: DIST_KM out on the extended centreline, on the 3 degree path to the point 300 m past the threshold, pointing along the runway.
    const pose = await page.evaluate((apt, id, km, roll, lat, up) => {
      const e = window.__sf2.hitsEnds().find((r) => r.airfield === apt && r.id === id);
      if (!e) return null;
      const aim = 300;
      const dist = km * 1000;
      const sx = Math.sin(e.course), cy = Math.cos(e.course);
      // Right of the course is (cos course, -sin course).
      const x = e.x + sx * (aim - dist) + Math.cos(e.course) * lat, y = e.y + cy * (aim - dist) - Math.sin(e.course) * lat;
      const z = e.z + Math.tan(3 * Math.PI / 180) * dist + up;
      const s = window.__sf2.state();
      const v = 85;
      s.pos.x = x; s.pos.y = y; s.pos.z = z;
      s.vel.x = sx * v; s.vel.y = cy * v; s.vel.z = -v * Math.sin(3 * Math.PI / 180);
      const q = window.__sf2.attitude(e.course, -3 * Math.PI / 180, roll * Math.PI / 180);
      s.q.w = q.w; s.q.x = q.x; s.q.y = q.y; s.q.z = q.z;
      s.omega.x = 0; s.omega.y = 0; s.omega.z = 0;
      return { x: Math.round(x), y: Math.round(y), z: Math.round(z), course: +(e.course * 180 / Math.PI).toFixed(1), len: Math.round(e.lengthM) };
    }, apt, id, DIST_KM, ROLL, LAT, UP);
    if (!pose) { check(`${apt} ${id} has an approach`, false, 'not in the list'); failed = true; continue; }
    await page.evaluate(() => window.__sf2.advance(0.05));
    await new Promise((r) => setTimeout(r, 1500));
    const shown = await page.evaluate(() => {
      const hud = window.__sf2.cockpit?.build?.hud?.hitsShown ?? null;
      return hud;
    });
    await page.screenshot({ path: `${OUT}/${apt}-${id}${TAG}.png` });
    if (HUD_PNG) {
      const url = await page.evaluate(() => window.__sf2.cockpit?.build?.hud?.canvas?.toDataURL('image/png') ?? null);
      if (url) writeFileSync(`${OUT}/${apt}-${id}${TAG}-hud.png`, Buffer.from(url.split(',')[1], 'base64'));
    }
    console.log(`  ${apt} ${id} at ${JSON.stringify(pose)} -> hits shown: ${JSON.stringify(shown)}`);
    check(`${apt} ${id}: highway leads to this end`, !!shown && shown.id === id && (shown.airfield ?? apt) === apt, JSON.stringify(shown));
    if (!shown || shown.id !== id) failed = true;
  }
  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  await browser.close();
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  try { process.kill(-server.pid); } catch { server.kill(); }
}
process.exit(failed || results.some((r) => !r.ok) ? 1 : 0);
