// Opens Play-Full-Reheat.html straight from disk (file://, no server), like a double-click, and checks that it starts.
//   node tools/check-single.mjs [file] [screenshot.png]
// A `world` folder next to the file is picked up like on Alex's Mac. REQUIRE_WORLD=1 makes the check fail if the game fell back
// to the built-in Keflavik terrain instead of loading the whole-Iceland world.
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const file = resolve(process.argv[2] ?? 'Play-Full-Reheat.html');
const shot = process.argv[3] ?? 'shots/single-file.png';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,720'],
  defaultViewport: { width: 1280, height: 720 },
});
let code = 0;
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`file://${file}?pr=1&paused=1&menu=0`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  await new Promise((r) => setTimeout(r, 1500));
  await page.mouse.click(640, 400);
  await page.keyboard.press('KeyH');
  await new Promise((r) => setTimeout(r, 1500));
  const help = await page.evaluate(() => document.querySelector('.help')?.textContent?.slice(0, 80) ?? '(no help panel)');
  const stats = await page.evaluate(() => window.__sf2.stats());
  const loadingHidden = await page.evaluate(() => getComputedStyle(document.getElementById('loading')).display === 'none');
  await page.screenshot({ path: shot });
  console.log({ loadingHidden, help, worldLoaded: stats.terrain !== null, terrain: stats.terrain, buildings: stats.buildings, calls: stats.calls, triangles: stats.triangles, problems: stats.problems.slice(0, 5), errors });
  if (!loadingHidden || errors.length) code = 1;
  if (process.env.REQUIRE_WORLD === '1' && stats.terrain === null) code = 1;
} catch (e) {
  console.error('FAILED:', e.message);
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
