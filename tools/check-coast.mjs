// Puts the camera at chosen spots and takes pictures of the coast and horizon, to look for the sea and land fighting each other.
//   node tools/check-coast.mjs [Play-Full-Reheat.html] [out-prefix]
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const file = resolve(process.argv[2] ?? 'Play-Full-Reheat.html');
const prefix = process.argv[3] ?? 'shots/coast';
// [name, x east, height, north, heading degrees (0 = north, 90 = east), pitch degrees (negative looks down)]
const VIEWS = [
  ['north-800', 0, 800, 0, 0, -4],
  ['east-800', 0, 800, 0, 90, -4],
  ['south-800', 0, 800, 0, 180, -4],
  ['west-800', 0, 800, 0, 270, -4],
  ['north-low', 0, 120, 0, 0, -1],
  ['high-5000', 0, 5000, 0, 20, -10],
];
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
});
try {
  const page = await browser.newPage();
  await page.goto(`file://${file}?pr=1&paused=1&hud=0&menu=0`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  for (const [name, x, h, n, heading, pitch] of VIEWS) {
    await page.evaluate((x, h, n, heading, pitch) => {
      const rig = window.__sf2.rig;
      rig.update = () => {};
      const cam = rig.camera;
      cam.position.set(x, h, -n);
      const a = (heading * Math.PI) / 180, p = (pitch * Math.PI) / 180;
      cam.up.set(0, 1, 0);
      cam.lookAt(x + Math.sin(a) * Math.cos(p) * 1000, h + Math.sin(p) * 1000, -n - Math.cos(a) * Math.cos(p) * 1000);
      cam.updateMatrixWorld(true);
    }, x, h, n, heading, pitch);
    await new Promise((r) => setTimeout(r, 2500));
    const a = await page.screenshot({ encoding: 'base64' });
    writeFileSync(`${prefix}-${name}.png`, Buffer.from(a, 'base64'));
    // Nudge the camera a few decimetres and take a second picture. A steady scene barely changes; sea and land fighting
    // for the same pixels flip colour at random, so the count of strongly changed pixels is the "flicker" number.
    await page.evaluate(() => {
      const cam = window.__sf2.rig.camera;
      cam.position.x += 0.31; cam.position.y += 0.17; cam.position.z += 0.23;
      cam.updateMatrixWorld(true);
    });
    await new Promise((r) => setTimeout(r, 1500));
    const b = await page.screenshot({ encoding: 'base64' });
    const changed = await page.evaluate(async (a, b) => {
      const load = (s) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = `data:image/png;base64,${s}`; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
      const da = px(ia), db = px(ib);
      let n = 0;
      for (let i = 0; i < da.length; i += 4) {
        if (Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2])) > 24) n++;
      }
      return n;
    }, a, b);
    console.log(name.padEnd(12), 'strongly changed pixels after a 0.4 m nudge:', changed);
  }
} finally {
  await browser.close();
}
