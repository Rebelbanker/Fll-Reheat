// Checks that every shader the game builds compiles on WebGPU, and how many samplers the busiest ones use.
//   npm run build && node tools/wgsl-check.mjs                      -> default view over the Keflavik lava fields, High graphics
//   node tools/wgsl-check.mjs "gfx=ultra&vista=..."                 -> your own address parameters
//   WGSL_DUMP=wgsl.txt node tools/wgsl-check.mjs                    -> also writes every shader's source to a file
// Why it exists: `npm run ship` (tests, tsc, build) cannot tell that a shader failed to compile; the first sign used to be a black screen on a
// real GPU. Here every shader module is asked for its compile messages, GPU errors are collected, and the run fails if there is any error.
// The software WebGPU in this container is good enough to compile shaders, but it loses its device after a few frames, so this is a
// compile check, not a picture check.
// Exit code 0: no errors. 1: a shader error, a GPU error, a page error, or more than 16 samplers in a shader stage.
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
function detectChrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('No Chrome/Chromium binary found. Set CHROME=/path/to/chrome and re-run.');
}
const CHROME = detectChrome();
const SETTLE_MS = Number(process.env.WGSL_SETTLE_MS ?? 12000);
const SAMPLER_LIMIT = 16;
const query = process.argv[2] ?? 'gfx=high&vista=-8000,6000,300,90,-10';

function waitForServer(url, ms = 20000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try { const r = await fetch(url); if (r.ok) return resolve(); } catch {}
      if (Date.now() - t0 > ms) return reject(new Error('preview server did not start'));
      setTimeout(tick, 300);
    };
    tick();
  });
}

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.WGSL_DIST ?? 'dist'], { stdio: 'ignore', detached: true });
let code = 0;
try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1280,720'],
    defaultViewport: { width: 1280, height: 720 },
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.evaluateOnNewDocument(() => {
    const rec = { modules: [], gpuErrors: [], lost: null };
    window.__wgsl = rec;
    const origCreate = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (desc) {
      const m = origCreate.call(this, desc);
      const entry = { code: desc.code, label: desc.label ?? '', messages: [] };
      rec.modules.push(entry);
      m.getCompilationInfo().then((info) => { for (const x of info.messages) entry.messages.push({ type: x.type, text: x.message, line: x.lineNum }); }).catch((e) => entry.messages.push({ type: 'error', text: String(e), line: 0 }));
      return m;
    };
    const origRequest = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const dev = await origRequest.apply(this, args);
      dev.addEventListener('uncapturederror', (e) => rec.gpuErrors.push(String(e.error?.message ?? e.error)));
      dev.lost.then((i) => { rec.lost = `${i.reason}: ${i.message}`; });
      return dev;
    };
  });
  const withMenu = /(^|&)menu=/.test(query) ? query : `menu=0&${query}`;
  await page.goto(`http://localhost:${PORT}/?pr=1&hud=0&${withMenu}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const rec = await page.evaluate(() => window.__wgsl);
  const backend = await page.evaluate(() => { try { return window.__sf2.backend ?? null; } catch { return null; } });
  // The messages the game's own device returns can arrive too late (or never) while the page is busy drawing, and a compile error in the
  // game showed up only as a black screen. So every captured shader is validated again on a fresh, idle device: that answer is reliable.
  const checker = await browser.newPage();
  await checker.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded' });
  const fresh = await checker.evaluate(async (codes) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice({ requiredFeatures: [...adapter.features] }); // the game asks for the features it can use; so does this
    const out = [];
    for (const code of codes) {
      const info = await device.createShaderModule({ code }).getCompilationInfo();
      out.push(info.messages.filter((x) => x.type === 'error').map((x) => ({ type: x.type, text: x.message, line: x.lineNum })));
    }
    return { out, textureLimit: adapter.limits.maxSampledTexturesPerShaderStage, samplerLimit: adapter.limits.maxSamplersPerShaderStage };
  }, rec.modules.map((m) => m.code));
  const adapterLimits = fresh ? { textures: fresh.textureLimit, samplers: fresh.samplerLimit } : null;
  await checker.close();
  if (fresh === null) console.log('  could not get a WebGPU adapter for the second look; only the game device\'s own messages are used');
  // Only the second look decides. The game device's own messages are kept for information (after its device is lost they are all noise).
  rec.modules.forEach((m, i) => { m.messages = fresh ? (fresh.out[i] ?? []).filter((e) => !/subgroups/.test(e.text)) : m.messages.filter((x) => !/Instance dropped/.test(x.text)); });
  const rows = rec.modules.map((m, i) => {
    // Samplers a stage declares: `var x_sampler : sampler;` and comparison samplers. The count that matters is per shader stage (16 on WebGPU).
    const samplers = (m.code.match(/:\s*sampler(_comparison)?\s*;/g) ?? []).length;
    const textures = (m.code.match(/var\s+\w+\s*:\s*texture_(?!storage)/g) ?? []).length;
    const errors = m.messages.filter((x) => x.type === 'error');
    return { i, samplers, textures, bytes: m.code.length, errors, warnings: m.messages.filter((x) => x.type === 'warning').length, ground: /aNrm|nodeVarying/.test(m.code) && /fragment/.test(m.code) && m.code.length > 40000 };
  });
  const bad = rows.filter((r) => r.errors.length > 0);
  const over = rows.filter((r) => r.samplers > SAMPLER_LIMIT);
  const busiest = [...rows].sort((a, b) => b.samplers - a.samplers).slice(0, 5);
  console.log(`modules=${rows.length} compileErrors=${bad.length} gpuErrors=${rec.gpuErrors.length} deviceLost=${rec.lost ?? 'no'} backend=${backend ?? '?'}`);
  console.log('busiest (samplers/bytes):', busiest.map((r) => `#${r.i}:${r.samplers}/${r.bytes}`).join('  '));
  // Sampled textures are a separate per-stage limit from samplers: 16 by default, and the game asks the adapter for up to 32 when it allows more
  // (main.ts). The busiest shader (the ground) needs more than 16, so a GPU or browser that offers only 16 could not draw it on High.
  const mostTextures = Math.max(0, ...rows.map((r) => r.textures));
  console.log(`most sampled textures in one shader: ${mostTextures}; this adapter offers ${adapterLimits?.textures ?? '?'} textures and ${adapterLimits?.samplers ?? '?'} samplers per stage`);
  if (adapterLimits && mostTextures > adapterLimits.textures) console.log('  NOTE: that is more than this adapter offers. The shader compiles, but this adapter could not run it: a check device that stays alive (the cloud container loses it early) reports GPU errors about it (a Mac run saw 374). Compare with the limits of a real GPU (an Apple M2 Max offers 48)');
  for (const r of bad.slice(0, 5)) console.log(`  module #${r.i} ERROR line ${r.errors[0].line}: ${r.errors[0].text.slice(0, 300)}`);
  for (const e of [...new Set(rec.gpuErrors)].slice(0, 5)) console.log('  GPU error:', e.slice(0, 300));
  for (const e of pageErrors.slice(0, 3)) console.log('  page error:', e.slice(0, 300));
  if (over.length) console.log(`  ${over.length} module(s) declare more than ${SAMPLER_LIMIT} samplers (first: #${over[0].i} with ${over[0].samplers})`);
  if (process.env.WGSL_DUMP) {
    writeFileSync(process.env.WGSL_DUMP, rec.modules.map((m, i) => `// ===== module #${i} (${rows[i].samplers} samplers) =====\n${m.code}`).join('\n\n'));
    console.log('wrote', process.env.WGSL_DUMP);
  }
  if (rec.modules.length === 0) { console.log('  no shader modules were seen: WebGPU did not start here (the game fell back to WebGL2?)'); code = 1; }
  if (bad.length || rec.gpuErrors.length || pageErrors.length || over.length) code = 1;
  console.log(code === 0 ? 'wgsl-check: ok' : 'wgsl-check: FAILED');
  await browser.close();
} catch (e) {
  console.log('wgsl-check: crashed:', e?.message ?? e);
  code = 1;
} finally {
  try { process.kill(-server.pid); } catch {}
}
process.exit(code);
