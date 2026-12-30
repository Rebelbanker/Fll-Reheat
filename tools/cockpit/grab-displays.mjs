// Saves what the game draws on the cockpit's displays, dials, lamps and head-up display, for the pictures made in Blender.
//   npm run build && node tools/cockpit/grab-displays.mjs out.json      (render_gr4.py then takes out.json as its last argument)
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
const server = spawn('npx', ['vite', 'preview', '--port', '4188', '--strictPort'], { stdio: 'ignore' });
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch('http://localhost:4188/')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], defaultViewport: { width: 320, height: 180 } });
  const page = await browser.newPage();
  await page.goto(`http://localhost:4188/?pr=1&menu=0&cam=cockpit&gfx=low&weather=clear&${process.argv[3] ?? ''}`);
  await page.waitForFunction('window.__sf2 && window.__sf2.ready && window.__sf2.frames > 40', { timeout: 170000 });
  const out = await page.evaluate(() => {
    const list = [];
    const b = window.__sf2.cockpit.build;
    b.root.updateMatrixWorld(true);
    b.root.traverse((o) => {
      const im = o.isMesh && o.material?.map?.image;
      if (!im || !im.toDataURL) return;
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      g.applyMatrix4(o.matrixWorld);
      list.push({ pos: [...g.attributes.position.array], uv: [...g.attributes.uv.array], png: im.toDataURL('image/png'), hud: o === b.hud.mesh, glow: o.material.type === 'MeshBasicMaterial' });
    });
    return list;
  });
  writeFileSync(process.argv[2], JSON.stringify(out));
  console.log(out.length, 'pictures');
  await browser.close();
} finally { server.kill(); }
process.exit(0);
