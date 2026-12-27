// Close-up pictures of the wingtip missiles from chosen angles, taken straight from the double-click page.
//   node tools/store-views.mjs [Play-Full-Reheat.html] [out-prefix] [extra URL options, e.g. "gear=0"]
// Views are given in the aircraft's own frame (metres): forward, right, up from the centre of gravity, and where to look.
// (The tool starts on the "10" end, so the aircraft faces east: forward = three.js +x and right = +z.)
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const file = resolve(process.argv[2] ?? 'Play-Full-Reheat.html');
const prefix = process.argv[3] ?? 'shots/store';
const extra = process.argv[4] ?? '';
// name, camera [forward, right, up], target [forward, right, up], field of view
const VIEWS = [
  // Right wing tip, from the side, the front, above, below and behind. Tip centre: forward -9.2, right 6.14, up -0.47.
  ['tip-side', [-9.2, 16, -0.5], [-9.2, 6.1, -0.47], 14],
  ['tip-front', [6, 6.3, -0.6], [-9.2, 6.1, -0.47], 12],
  ['tip-front34', [-3.5, 11, 2.2], [-9.2, 6.1, -0.47], 22],
  ['tip-rear34', [-16.5, 10, 1.5], [-9.4, 6.1, -0.47], 20],
  ['tip-above', [-9.2, 6.2, 9], [-9.2, 6.1, -0.47], 20],
  ['tip-below', [-9.2, 6.2, -9], [-9.2, 6.1, -0.47], 20],
  ['tip-rear', [-24, 5.9, -0.5], [-9.2, 5.9, -0.47], 12],
  ['whole-front34', [24, 16, 5], [-4, 0, -0.5], 38],
  ['whole-rear34', [-26, 14, 6], [-4, 0, -0.5], 38],
  ['whole-above', [-3, 0, 32], [-3, 0, 0], 40],
];
// Only some views: VIEWS=tip-side,tip-front. Gear position 0..1 (1 = down): GEARPOS=0.5.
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
