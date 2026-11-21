import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
const PORT = 4176;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { cwd: '/home/claude/sf2', stdio: 'ignore', detached: true });
await new Promise((r) => setTimeout(r, 3000));
try {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&paused=1&sound=0&at=range&load=strike-bay`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const rows = await page.evaluate(() => {
    const out = [];
    for (const z of [-1, 0.5, 2.5, 3.5]) {
      out.push({ z, x0: window.__sf2.probeModel(0, z).join(','), xp3: window.__sf2.probeModel(0.35, z).join(','), xp7: window.__sf2.probeModel(0.7, z).join(',') });
    }
    return out;
  });
  for (const r of rows) console.log(JSON.stringify(r));
  await browser.close();
} finally { try { process.kill(-server.pid); } catch {} }
