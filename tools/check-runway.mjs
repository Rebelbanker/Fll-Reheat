// Checks that the runway paving is not covered by the ground along the take-off run (the Build 8 bug: the paving vanished in a straight
// line just behind the aircraft). It moves to several points on the roll with a chase camera, takes a picture, and looks at the bottom
// rows of the picture, where the paving should be dark asphalt, not pale ground.
//   npm run build && node tools/check-runway.mjs [seconds-into-the-roll ...]      (default 1 8 15; exit code 1 if the paving is covered)
//   RW_HIDE=1 node tools/check-runway.mjs 15    also takes a picture with each top-level scenery group hidden in turn, to find what covers it
//   RW_QUERY="end=10&demo=takeoff&paused=1" ... to try the other runway end or other weather
// This machine has no GPU (software GL), so pictures are right and frame rates mean nothing.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4174;
const OUT = process.env.SHOT_DIR ?? 'shots/runway';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const QUERY = process.env.RW_QUERY ?? 'demo=takeoff&paused=1';
const SKIPS = process.argv.slice(2).length ? process.argv.slice(2) : ['1', '8', '15'];
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let code = 0;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await sleep(300); }
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,720'],
    defaultViewport: { width: 1280, height: 720 },
  });
  for (const skip of SKIPS) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&${QUERY}&skip=${skip}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
    await sleep(1500);
    const info = await page.evaluate(() => {
      const s = window.__sf2.state();
      return { t: +s.time.toFixed(1), x: +s.pos.x.toFixed(1), y: +s.pos.y.toFixed(1) };
    });
    await page.screenshot({ path: `${OUT}/s${skip}-all.png` });
    // Mean brightness of two patches at the very bottom of the picture, left and right of the centre line, clear of the HUD panels.
    const patches = [[250, 700], [1000, 700]];
    const bright = [];
    for (const [x, y] of patches) {
      const b64 = await page.screenshot({ clip: { x, y, width: 60, height: 12 }, encoding: 'base64' });
      bright.push(await page.evaluate(async (b64) => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return Math.round(s / (d.length / 4));
      }, b64));
    }
    // Asphalt (lit by the default weather) is dark, about 40-70. The ground beside and under it is paler, about 80+.
    const covered = bright.some((v) => v > 78);
    console.log(`roll ${skip} s`, JSON.stringify(info), 'bottom-of-picture brightness', bright.join(', '), covered ? 'PAVING COVERED' : 'ok');
    if (covered) code = 1;
    if (process.env.RW_HIDE) {
      const n = await page.evaluate(() => window.__sf2.scene.children.length);
      for (let k = 0; k < n; k++) {
        await page.evaluate((k) => { for (const [i, o] of window.__sf2.scene.children.entries()) o.visible = i !== k; }, k);
        await sleep(400);
        await page.screenshot({ path: `${OUT}/s${skip}-hide${k}.png` });
      }
    }
    if (errors.length) { console.log('  ERRORS', errors.slice(0, 3)); code = 1; }
    await page.close();
  }
  await browser.close();
} catch (e) { console.error(e); code = 1; } finally { server.kill(); }
process.exit(code);
