// Flies the debug camera across the country in headless Chrome and reports what the scenery code did on the way:
// graphics objects alive (they must stay bounded), draw calls and triangles, time the scenery code spent per frame, and any
// world file that failed to load. It cannot measure frame rate (this machine has no GPU); it can prove nothing leaks or stalls.
//   npm run build && node tools/fly-through.mjs [startE,startN,alt,heading] [speedE,speedN] [frames] [flags]
//   default: from the Reykjanes peninsula east over Reykjavik's hills toward Hekla at 3 km/s (a stretched time step), 360 frames.
// Build C0 flags (any order, after or instead of the numbers):
//   --real-gpu        use this computer's real Chrome and GPU in a visible window (for frame rate). Without it the run is
//                     software-rendered and only proves nothing leaks or stalls.
//   --size=WxH        window size (default 640x360, or 1920x1080 with --real-gpu)
//   --query=a=1&b=2   extra address settings, e.g. --query=gfx=best or --query=resscale=0.75
//   --csv=path        write every sample to a CSV file (default shots/fly-through-<time>.csv)
//   --tag=name        a label put in the CSV file name and each row (e.g. mac-4k-best)
// On a Mac, Chrome is found in /Applications; elsewhere set CHROME=/path/to/chrome.
// Real-GPU runs add ?perf=1 so the game times each GPU pass (where the browser offers WebGPU timestamp queries).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 4174;
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const i = a.indexOf('=');
  return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
}));
const pos = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const start = (pos[0] ?? '-8000,6000,2200,90').split(',');
const speed = pos[1] ?? '3000,0';
const frames = Number(pos[2] ?? 360);
const realGpu = flags['real-gpu'] === true;
const [winW, winH] = String(flags.size ?? (realGpu ? '1920x1080' : '640x360')).split('x').map(Number);
const tag = typeof flags.tag === 'string' ? flags.tag : (realGpu ? 'real-gpu' : 'software');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const csvPath = typeof flags.csv === 'string' ? flags.csv : `shots/fly-through-${tag}-${stamp}.csv`;
const chromePath = process.env.CHROME
  ?? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
  ].find((p) => existsSync(p))
  ?? '/usr/bin/google-chrome';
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
  const browser = await puppeteer.launch(realGpu
    ? {
      executablePath: chromePath,
      headless: false,
      args: [`--window-size=${winW},${winH}`, '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
      defaultViewport: null,
    }
    : {
      executablePath: chromePath,
      headless: 'new',
      args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${winW},${winH}`],
      defaultViewport: { width: winW, height: winH },
    });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const extra = typeof flags.query === 'string' ? `&${flags.query}` : '';
  await page.goto(`http://localhost:${PORT}/?${realGpu ? 'perf=1' : 'pr=1'}&hud=0&vista=${start.join(',')},-6&vistaMove=${speed}${extra}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
  const rows = [];
  let frame = 0;
  while (frame < frames) {
    await page.waitForFunction(`window.__sf2.frames >= ${frame + 30}`, { timeout: 240000 }).catch(() => {});
    frame += 30;
    const s = await page.evaluate(() => ({ ...window.__sf2.stats(), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null }));
    s.frame = frame;
    rows.push(s);
    console.log(
      `frame ${String(frame).padStart(4)} at ${s.vista.join(',').padEnd(14)} geoms=${String(s.geometries).padEnd(4)} tex=${String(s.textures).padEnd(3)} calls=${String(s.calls).padEnd(4)} ` +
      `tris=${String(s.triangles).padEnd(7)} tiles=${String(s.terrain.tilesVisible).padEnd(3)} photos=${s.terrain.detailPhotos} bldg=${s.buildings.instancesVisible} ` +
      `scenery=${s.worldMs}ms (worst ${s.worldMsWorst}) loading=${s.loading} heap=${s.heapMB}MB` +
      (s.perf ? ` | ${s.perf.fps}fps ${s.perf.frameMs}ms p95=${s.perf.frameMsP95} js=${s.perf.jsMs}${s.perf.gpuMs !== null ? ` gpu=${s.perf.gpuMs}` : ''}` : ''),
    );
  }
  // Build C0: one CSV row per sample, with GPU ms per pass as extra columns.
  const sections = [...new Set(rows.flatMap((r) => (r.perf?.gpu ?? []).map((g) => g.section)))];
  const header = ['tag', 'frame', 'east', 'north', 'fps', 'frameMs', 'frameMsP95', 'frameMsWorst', 'jsMs', 'gpuMs', ...sections.map((x) => `gpu_${x}`),
    'drawW', 'drawH', 'tier', 'calls', 'triangles', 'geometries', 'textures', 'tilesVisible', 'sceneryMs', 'sceneryMsWorst', 'loading', 'heapMB'];
  const csv = [header.join(',')];
  for (const r of rows) {
    const p = r.perf ?? {};
    const g = new Map((p.gpu ?? []).map((x) => [x.section, x.ms]));
    csv.push([tag, r.frame, r.vista?.[0], r.vista?.[1], p.fps, p.frameMs, p.frameMsP95, p.frameMsWorst, p.jsMs, p.gpuMs ?? '', ...sections.map((x) => g.get(x) ?? ''),
      p.drawW, p.drawH, p.tier, r.calls, r.triangles, r.geometries, r.textures, r.terrain?.tilesVisible ?? '', r.worldMs, r.worldMsWorst, r.loading, r.heapMB ?? ''].join(','));
  }
  mkdirSync(dirname(csvPath), { recursive: true });
  writeFileSync(csvPath, csv.join('\n') + '\n');
  console.log(`CSV: ${csvPath}`);
  const perfRows = rows.filter((r) => r.perf && r.perf.frameMs > 0);
  if (perfRows.length) {
    const avg = (f) => perfRows.reduce((a, r) => a + f(r), 0) / perfRows.length;
    console.log({ tag, meanFps: +(1000 / avg((r) => r.perf.frameMs)).toFixed(1), meanFrameMs: +avg((r) => r.perf.frameMs).toFixed(2), worstP95Ms: Math.max(...perfRows.map((r) => r.perf.frameMsP95)), worstFrameMs: Math.max(...perfRows.map((r) => r.perf.frameMsWorst)), gpuNote: perfRows.at(-1).perf.gpuNote });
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
