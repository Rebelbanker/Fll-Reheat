// Headless screenshot of the built game at a named start place (Build G1 graphics checks). Not part of the shipped game.
// Usage: node tools/g1-shot.mjs <out-name> "<query>" [waitMs]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
const PORT = Number(process.env.QA_PORT ?? 4180);
const OUT = resolve(process.env.QA_DIR ?? 'shots/g1');
const W = Number(process.env.SHOT_W ?? 1280), H = Number(process.env.SHOT_H ?? 720);
const [name, query, waitMs = '2500'] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const chrome = process.env.CHROME ?? ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', 'dist'], { stdio: 'ignore', detached: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let code = 0;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await sleep(250); }
  const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', `--window-size=${W},${H}`], defaultViewport: { width: W, height: H } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text().slice(0, 300)); });
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&paused=1&${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 300000 });
  await page.waitForFunction('window.__sf2.stats().loading === 0', { timeout: 300000 }).catch(() => {});
  await sleep(Number(waitMs));
  await page.screenshot({ path: `${OUT}/${name}.png` });
  if (process.env.EVAL) console.log('[g1-shot] eval', JSON.stringify(await page.evaluate(`(async () => { ${process.env.EVAL} })()`)));
  const st = await page.evaluate(() => { const s = window.__sf2.stats(); return { calls: s.calls, tris: s.triangles, terrain: s.terrain, problems: s.problems, loading: s.loading }; });
  console.log(`[g1-shot] ${name}`, JSON.stringify(st), errors.length ? `ERR/WARN: ${errors.slice(0, 4).join(' | ')}` : 'clean');
  await browser.close();
} catch (e) { console.error('[g1-shot] fatal', e); code = 1; } finally { try { process.kill(-server.pid); } catch { server.kill(); } }
process.exit(code);
