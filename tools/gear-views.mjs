// Close-up pictures of the landing gear from chosen angles, taken straight from the double-click page.
//   node tools/gear-views.mjs [Play-Full-Reheat.html] [out-prefix] [extra URL options, e.g. "gear=0"]
// Views are given in the aircraft's own frame (metres): forward, right, up from the centre of gravity, and where to look.
// (The tool starts on the "10" end, so the aircraft faces east: forward = three.js +x and right = +z.)
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const file = resolve(process.argv[2] ?? 'Play-Full-Reheat.html');
const prefix = process.argv[3] ?? 'shots/gear';
const extra = process.argv[4] ?? '';
// name, camera [forward, right, up], target [forward, right, up], field of view
const VIEWS = [
  ['side', [-1.5, 22, 1.0], [-1.5, 0, -2.2], 40],
  ['front', [30, 0, 1.5], [-1.5, 0, -2.2], 24],
  ['front34', [18, 11, 0.2], [-1.0, 0, -2.2], 40],
  ['rear34', [-17, 10, -0.5], [-1.5, 0, -2.4], 40],
  ['belly', [-1.0, 0, -9.0], [-1.0, 0, 1.0], 55],
  ['nose-side', [6.7, 9, 1.4], [6.7, 0, -2.0], 38],
  ['main-close', [4.5, 5.5, 1.2], [-1.2, 1.9, -2.3], 40],
  ['main-front-close', [14, 3, 1.8], [-1.2, 1.9, -2.3], 28],
  ['nose-close', [13, 4, 1.4], [6.7, 0, -2.4], 24],
];
// Only some views: VIEWS=main-close,nose-close. Gear position 0..1 (1 = down): GEARPOS=0.5.
const only = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
const gearPos = process.env.GEARPOS !== undefined ? Number(process.env.GEARPOS) : null;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
});
try {
  const page = await browser.newPage();
  await page.goto(`file://${file}?pr=1&paused=1&hud=0&menu=0&world=0&end=10${extra ? `&${extra}` : ''}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  if (gearPos !== null) await page.evaluate((g) => { window.__sf2.state().gearPos = g; }, gearPos);
  for (const [name, cam, target, fov] of VIEWS.filter((v) => !only || only.includes(v[0]))) {
    await page.evaluate((cam, target, fov) => {
      const api = window.__sf2;
      api.rig.update = () => {};
      const c = api.rig.camera;
      // Aircraft heading east at the start: forward = three +x, right = three +z, up = three +y. (Sim x east, y north, z up.)
      const pos = api.state().pos;
      const base = { x: pos.x, y: pos.z, z: -pos.y };
      const at = (v) => ({ x: base.x + v[0], y: base.y + v[2], z: base.z + v[1] });
      const p = at(cam), t = at(target);
      c.position.set(p.x, p.y, p.z);
      c.fov = fov; c.updateProjectionMatrix();
      c.up.set(0, 1, 0);
      c.lookAt(t.x, t.y, t.z);
      c.updateMatrixWorld(true);
    }, cam, target, fov);
    await new Promise((r) => setTimeout(r, 2200));
    const png = await page.screenshot({ encoding: 'base64' });
    writeFileSync(`${prefix}-${name}.png`, Buffer.from(png, 'base64'));
    console.log('saved', `${prefix}-${name}.png`);
  }
} finally {
  await browser.close();
}
