// Checks the graphics-card FFT sea against the slow CPU copy of its maths, and measures how much foam it makes.
//   npm run build && node tools/check-fft.mjs [quality]
// This machine has no GPU, so Chrome uses a software renderer: values are right, speed is meaningless.
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const quality = process.argv[2] ?? 'medium';
const sea = process.argv[3] ?? '6';
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore' });
let code = 0;
try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=640,360'],
    defaultViewport: { width: 640, height: 360 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?pr=1&vista=-9000,0,250,90,-8&hud=0&seat=20&sea=${sea}&oceanq=${quality}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  const result = await page.evaluate(() => {
    const api = window.__sf2;
    const fft = api.ocean.fft;
    if (!fft) return { error: 'no FFT sea (float render targets missing?)' };
    const out = { mode: api.ocean.info(), cascades: [] };
    for (let c = 0; c < fft.cascadeCount; c++) {
      const gpu = fft.readCascade(c);
      const cpu = api.fftReference(fft.cascades[c], 20);
      const n = fft.n;
      let maxErr = 0; let maxVal = 0; let errSlope = 0; let maxSlope = 0; let foamSum = 0; let foamMax = 0; let foamOver = 0;
      for (let i = 0; i < n * n; i++) {
        maxErr = Math.max(maxErr, Math.abs(gpu[i * 4] - cpu.h[i]));
        maxVal = Math.max(maxVal, Math.abs(cpu.h[i]));
        errSlope = Math.max(errSlope, Math.abs(gpu[i * 4 + 1] - cpu.sx[i]), Math.abs(gpu[i * 4 + 2] - cpu.sz[i]));
        maxSlope = Math.max(maxSlope, Math.abs(cpu.sx[i]), Math.abs(cpu.sz[i]));
        foamSum += gpu[i * 4 + 3];
        foamMax = Math.max(foamMax, gpu[i * 4 + 3]);
        if (gpu[i * 4 + 3] > 0.5) foamOver++;
      }
      out.cascades.push({ c, tile: fft.layouts[c].tileM, foamCascade: fft.layouts[c].foam, maxHeight: +maxVal.toFixed(3), heightErr: +maxErr.toExponential(2), maxSlope: +maxSlope.toFixed(3), slopeErr: +errSlope.toExponential(2), foamMean: +(foamSum / (n * n)).toFixed(4), foamMax: +foamMax.toFixed(3), foamOver50: +(foamOver / (n * n)).toFixed(4) });
    }
    return out;
  });
  console.log(JSON.stringify(result, null, 1));
  if (errors.length) { console.log('ERRORS', errors.slice(0, 3)); code = 1; }
  await browser.close();
} catch (e) { console.error(e); code = 1; } finally { server.kill(); }
process.exit(code);
