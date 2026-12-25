// Screenshots of the built game on this computer's real GPU (real Chrome, visible window, WebGPU when available).
// Unlike tools/shot.mjs and tools/visual-qa.mjs (software renderer), these show what a player actually sees.
//   npm run build && node tools/gpu-shots.mjs                     -> standard set into shots/gpu/<tag>/
//   node tools/gpu-shots.mjs --tag=before                         -> name the output folder
//   node tools/gpu-shots.mjs --only=03-high --query=weather=fair  -> one shot, extra URL parameters
// Each shot uses the debug camera: vista=east,north,altitude,heading,pitch (metres from Keflavik, degrees).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4176;
const flags = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const [k, ...v] = a.slice(2).split('=');
  return [k, v.length ? v.join('=') : true];
}));
const tag = typeof flags.tag === 'string' ? flags.tag : 'latest';
const extra = typeof flags.query === 'string' ? `&${flags.query}` : '';
const [W, H] = String(flags.size ?? '1600x900').split('x').map(Number);
const OUT = `shots/gpu/${tag}`;

export const GPU_SHOTS = [
  ['01-low-coast', '-4000,9000,120,20,-2'],
  ['02-low-inland', '22000,4000,250,70,-3'],
  ['03-mid-mountains', '30000,15000,1500,60,-4'],
  ['04-high-horizon', '10000,10000,6000,80,-3'],
  ['05-very-high', '0,0,11000,90,-6'],
  ['06-low-downlook', '26000,9000,450,80,-25'],
];

const chromePath = process.env.CHROME ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
].find((p) => existsSync(p));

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
  mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: false,
    args: [`--window-size=${W},${H + 90}`, '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
    defaultViewport: { width: W, height: H },
  });
  const jobs = GPU_SHOTS.filter(([n]) => !flags.only || String(flags.only).split(',').includes(n));
  const report = [];
  for (const [name, vista] of jobs) {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(`http://localhost:${PORT}/?hud=0&vista=${vista}${extra}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
    const f0 = await page.evaluate(() => window.__sf2.frames);
    await page.waitForFunction(`window.__sf2.frames >= ${f0 + 90}`, { timeout: 120000 }).catch(() => {});
    const gpu = await page.evaluate(async () => {
      if (!navigator.gpu) return 'no WebGPU';
      const a = await navigator.gpu.requestAdapter();
      return a ? `WebGPU ${a.info?.vendor ?? ''} ${a.info?.architecture ?? ''}`.trim() : 'WebGPU (no adapter)';
    });
    await page.screenshot({ path: `${OUT}/${name}.png` });
    report.push({ name, vista, gpu, errors: errors.slice(0, 3) });
    console.log(`${name}: ${gpu}${errors.length ? ` ERRORS: ${errors[0]}` : ''}`);
    if (errors.length) code = 1;
    await page.close();
  }
  writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  await browser.close();
} catch (e) {
  console.error('FAILED:', e.message);
  code = 1;
} finally {
  server.kill();
}
process.exit(code);
