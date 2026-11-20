// Renders the little pictures on the mission screen: one per weather and one per start place, from the game itself.
//   npm run build && node tools/make-mission-art.mjs        -> PNGs in shots/art
//   python3 tools/make_mission_art.py                        -> turns them into src/ui/missionArt.ts (small JPEGs baked into the game)
// Needs the whole-country world folder. Like tools/shot.mjs, it draws with a software renderer, so it takes a while and frame rate means nothing.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4174;
const OUT = 'shots/art';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const W = 800;
const H = 450;

// Weather: the same view every time (over the coast near Keflavik, looking out to sea), with the weather clock frozen so only the weather changes.
const WEATHER = ['clear', 'fair', 'showers', 'overcast', 'rain', 'storm'].map((id) => [`w-${id}`, `weather=${id}&wxt=300&vista=3500,2500,260,285,1`]);

// Places: just above the ground, looking along the heading each start uses. [id, east, north, heightMsl, heading, pitch]
const PLACES = [
  ['keflavik', 0, 0, 420, 100, -6],
  ['reykjanes', -4866, -18880, 330, 60, -5],
  ['bluelagoon', 7671, -11696, 420, 45, -5],
  ['reykjavik', 32271, 18183, 420, 300, -5],
  ['snaefellsjokull', -55683, 91862, 1900, 90, -8],
  ['thingvellir', 71541, 31028, 600, 80, -5],
  ['hekla', 141000, -3500, 1250, 22, 3], // from the south-west, looking at the volcano (the start itself is over the summit)
  ['vestmannaeyjar', 116362, -58326, 380, 0, -5],
  ['eyjafjallajokull', 148538, -35928, 2100, 270, -8],
  ['jokulsarlon', 313369, 22880, 420, 270, -5],
  ['akureyri', 206482, 196684, 520, 340, -5],
// High places are drawn in clear weather: at that height the camera would otherwise sit right inside the cloud layer.
].map(([id, x, y, alt, hdg, pitch]) => [`p-${id}`, `weather=${alt > 1000 ? 'clear' : 'fair'}&wxt=300&vista=${x},${y},${alt},${hdg},${pitch}`]);

// Aircraft: the model on the runway, from the side and a little above.
const AIRCRAFT = [['a-tsr2', 'weather=fair&wxt=300&paused=1&cam=orbit&yaw=35&pitch=14&dist=42']];

const only = process.argv[2] ? new Set(process.argv.slice(2)) : null;
const jobs = [...AIRCRAFT, ...WEATHER, ...PLACES].filter(([n]) => !only || only.has(n));
mkdirSync(OUT, { recursive: true });

const waitForServer = async (url, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    try { if ((await fetch(url)).ok) return; } catch {}
    if (Date.now() - t0 > ms) throw new Error('preview server did not start');
    await new Promise((r) => setTimeout(r, 300));
  }
};

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore' });
let code = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`],
    defaultViewport: { width: W, height: H },
  });
  for (const [name, query] of jobs) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://localhost:${PORT}/?pr=1&hud=0&menu=0&clouds=high&oceanq=medium&${query}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
    // Let the streaming of the ground and its photos settle.
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const st = await page.evaluate(() => window.__sf2.stats().loading);
      if (st === 0 && i > 3) break;
    }
    await page.screenshot({ path: `${OUT}/${name}.png` });
    console.log(name, errors.length ? 'ERRORS: ' + errors.slice(0, 2).join(' | ') : 'ok');
    if (errors.length) code = 1;
    await page.close();
  }
  await browser.close();
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  server.kill();
}
process.exit(code);
