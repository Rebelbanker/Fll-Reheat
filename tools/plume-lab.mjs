// Pictures of the reheat plume on its own, from chosen angles, for tuning the shader (see tools/plume-lab/lab.ts for the options).
//   node tools/plume-lab.mjs name "yaw=0&pitch=3&dist=12&reheat=1"  [name2 "query2" ...]      -> ./shots/plume/<name>.png
// This machine has no GPU, so Chrome uses a software renderer: pictures are right, speed is meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 5199;
const OUT = process.env.SHOT_DIR ?? 'shots/plume';
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
mkdirSync(OUT, { recursive: true });
const jobs = [];
for (let i = 2; i + 1 < process.argv.length + 1; i += 2) if (process.argv[i]) jobs.push([process.argv[i], process.argv[i + 1] ?? '']);
const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const wait = async () => { for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) return; } catch {} await new Promise((r) => setTimeout(r, 300)); } throw new Error('vite did not start'); };
let code = 0;
try {
  await wait();
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
  for (const [name, query] of jobs) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const w = Number(/(?:^|&)w=(\d+)/.exec(query)?.[1] ?? 1280), h = Number(/(?:^|&)h=(\d+)/.exec(query)?.[1] ?? 720);
    await page.setViewport({ width: w, height: h });
    await page.goto(`http://localhost:${PORT}/tools/plume-lab/index.html?${query}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__done === true', { timeout: 120000 });
    await page.screenshot({ path: `${OUT}/${name}.png` });
    console.log(name, errors.length ? 'ERRORS: ' + errors.slice(0, 3).join(' | ') : 'ok');
    if (errors.length) code = 1;
    await page.close();
  }
  await browser.close();
} catch (e) { console.error(e); code = 1; }
finally { server.kill(); process.exit(code); }
