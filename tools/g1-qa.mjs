// Build G1 picture checks in one headless session (software GL, so slow): runs a list of steps against one loaded page.
// Usage: node tools/g1-qa.mjs <steps.json>   steps: [{shot:"name"} | {eval:"js"} | {wait:ms} | {frames:n}]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
const PORT = Number(process.env.QA_PORT ?? 4181);
const OUT = resolve(process.env.QA_DIR ?? 'shots/g1');
const W = Number(process.env.SHOT_W ?? 1280), H = Number(process.env.SHOT_H ?? 720);
const { query, steps } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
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
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&paused=1&${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 300000 });
  await page.waitForFunction('window.__sf2.stats().loading === 0', { timeout: 300000 }).catch(() => {});
  // wait n rendered frames (the post-fx counter is the clock)
  const frames = async (n) => { const f0 = await page.evaluate('window.__sf2.post().taaFrames'); const t0 = Date.now(); const want = f0 + n; while ((await page.evaluate('window.__sf2.post().taaFrames')) < want && Date.now() - t0 < 240000) await sleep(300); };
  for (const st of steps) {
    if (st.wait) await sleep(st.wait);
    if (st.frames) await frames(st.frames);
    if (st.eval) console.log('[g1-qa] eval', JSON.stringify(await page.evaluate(`(async () => { ${st.eval} })()`)));
    if (st.shot) { await page.screenshot({ path: `${OUT}/${st.shot}.png` }); console.log('[g1-qa] shot', st.shot); }
  }
  console.log(errors.length ? `[g1-qa] ERRORS ${errors.slice(0, 5).join(' | ')}` : '[g1-qa] clean');
  await browser.close();
} catch (e) { console.error('[g1-qa] fatal', e); code = 1; } finally { try { process.kill(-server.pid); } catch { server.kill(); } }
process.exit(code);
