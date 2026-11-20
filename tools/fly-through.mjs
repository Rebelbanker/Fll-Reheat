// Flies the debug camera across the country in headless Chrome and reports what the scenery code did on the way:
// graphics objects alive (they must stay bounded), draw calls and triangles, time the scenery code spent per frame, and any
// world file that failed to load. It cannot measure frame rate (this machine has no GPU); it can prove nothing leaks or stalls.
//   npm run build && node tools/fly-through.mjs [startE,startN,alt,heading] [speedE,speedN] [frames]
//   default: from the Reykjanes peninsula east over Reykjavik's hills toward Hekla at 3 km/s (a stretched time step), 360 frames.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4174;
const start = (process.argv[2] ?? '-8000,6000,2200,90').split(',');
const speed = process.argv[3] ?? '3000,0';
const frames = Number(process.argv[4] ?? 360);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', 'dist'], { stdio: 'ignore' });

const wait = async (url) => {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('preview server did not start');
};

let code = 0;
try {
  await wait(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=640,360'],
    defaultViewport: { width: 640, height: 360 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?pr=1&hud=0&vista=${start.join(',')},-6&vistaMove=${speed}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
  const rows = [];
  let frame = 0;
  while (frame < frames) {
    await page.waitForFunction(`window.__sf2.frames >= ${frame + 30}`, { timeout: 240000 }).catch(() => {});
    frame += 30;
    const s = await page.evaluate(() => ({ ...window.__sf2.stats(), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }));
    rows.push(s);
    console.log(
      `frame ${String(frame).padStart(4)} at ${s.vista.join(',').padEnd(14)} geoms=${String(s.geometries).padEnd(4)} tex=${String(s.textures).padEnd(3)} calls=${String(s.calls).padEnd(4)} ` +
      `tris=${String(s.triangles).padEnd(7)} tiles=${String(s.terrain.tilesVisible).padEnd(3)} photos=${s.terrain.detailPhotos} bldg=${s.buildings.instancesVisible} ` +
      `scenery=${s.worldMs}ms (worst ${s.worldMsWorst}) loading=${s.loading} heap=${s.heapMB}MB`,
    );
  }
  mkdirSync('shots', { recursive: true });
  await page.screenshot({ path: process.env.SHOT_OUT ?? 'shots/fly-through-end.png' });
  const last = rows[rows.length - 1];
  const geoms = rows.map((r) => r.geometries);
  const problems = [...new Set(rows.flatMap((r) => r.problems))];
  console.log({ geometriesMin: Math.min(...geoms), geometriesMax: Math.max(...geoms), texturesMax: Math.max(...rows.map((r) => r.textures)), worstSceneryMs: Math.max(...rows.map((r) => r.worldMsWorst)), problems: problems.slice(0, 5), errors: errors.slice(0, 3), endAt: last.vista });
  if (errors.length || problems.length) code = 1;
} catch (e) {
  console.error('FAILED:', e.message);
  code = 1;
} finally {
  server.kill();
}
process.exit(code);
