// Pictures of craters, wrecks and smoke left by earlier flights (scarView.ts), on the south coast road.
//   npm run build && node tools/scar-shots.mjs /tmp/out ["gfx=high&..."]      needs dist/world
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const [out = 'shots/scars', extra = 'gfx=medium'] = process.argv.slice(2);
const PORT = Number(process.env.PORT ?? 4181);
mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A straight stretch of Route 1 on the flat south coast; columns are laid out along it.
const ROAD = { x: Number(process.env.E ?? 100000), y: Number(process.env.N ?? -26000) };
let browser;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await wait(300); }
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', protocolTimeout: 240000,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    defaultViewport: { width: 1280, height: 720 },
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('error', String(e)));
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&hud=0&weather=${process.env.WX ?? 'clear'}&synoptic=0&season=summer&${extra}&vista=${ROAD.x},${ROAD.y},300,0,-20`, { waitUntil: 'load' });
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
  const at = await page.evaluate((r) => {
    const g = window.__sf2.groundAt;
    const road = window.__sf2.scarRoad(r.x, r.y, 12, 40);
    const s = [];
    const T = ['t-80bv', 'btr-80', 'bmp-2', 'ural-4320', 'kamaz-fuel', 'sa-13-telar', 'mt-lb', 'ural-4320', 'bm-21', 't-80bv', 'fuel-tank', 'btr-80'];
    road.forEach((p, i) => s.push({ t: T[i], x: p.x + (i % 2 ? 9 : -9), y: p.y, a: p.a + (i * 37) % 40, h: i % 3 === 0 ? 20 : 17, u: `x${i}` }));
    const m = road[6];
    for (let i = 0; i < 9; i++) s.push({ t: 'crater', x: m.x + Math.sin(i * 2.4) * (20 + i * 14), y: m.y + Math.cos(i * 2.4) * (20 + i * 14), a: i % 2 ? 7 : 5, h: i < 6 ? 20 : -30 });
    s.push({ t: 'crash', x: m.x + 130, y: m.y + 90, a: 40, h: 20 });
    window.__sf2.setScars(s, 20.8);
    return { x: m.x, y: m.y, z: g(m.x, m.y) };
  }, ROAD);
  console.log(JSON.stringify(at));
  console.log('wind at 10, 50, 100, 200 m (blows towards, degrees; m/s):', await page.evaluate((p) => [10, 50, 100, 200].map((h) => { const w = window.__sf2.smokeWind(p.x, p.y, p.z + h); return `${Math.round((Math.atan2(w.x, w.y) * 180 / Math.PI + 360) % 360)} ${Math.hypot(w.x, w.y).toFixed(1)}`; }).join(', '), at));
  const ship = await page.evaluate(() => {
    const g = window.__sf2.groundAt;
    // Water with the shore about 400 m off, near the Höfn beaches.
    for (let r = 0; r < 12000; r += 200) for (let k = 0; k < 16; k++) {
      const x = 357200 + r * Math.sin(k * Math.PI / 8), y = 50200 + r * Math.cos(k * Math.PI / 8);
      if (g(x, y) <= 0 && g(x + 200, y) <= 0 && g(x, y + 450) > 2) return { x, y };
    }
    return null;
  });
  if (process.env.ONLY === 'ship') {
    await page.evaluate((p) => window.__sf2.setScars([{ t: 'ship-ropucha', x: p.x, y: p.y, a: 60, h: 14 }, { t: 'ship-aist', x: p.x - 260, y: p.y + 80, a: 200, h: -20 }], 20.8), ship);
    Object.assign(at, ship, { z: 0 });
  }
  const views = { high: [0, -60, 650, 0, -84], ship: [60, -420, 45, 0, -5], low: [0, -260, 60, 0, -9], close: [30, -75, 26, -20, -16], top: [0, -20, 210, 0, -80], far: [0, -5000, 500, 0, -4], far15: [0, -15000, 900, 0, -2] };
  for (const [name, [dx, dy, up, h, p]] of Object.entries(views)) {
    if (!(process.env.ONLY ?? 'low,close,top').split(',').includes(name)) continue;
    await page.evaluate((v) => window.__sf2.setVista(v), [at.x + dx, at.y + dy, at.z + up, h, p]);
    await wait(name === 'low' ? 14000 : 9000);
    await page.screenshot({ path: `${out}/${name}.png` });
    console.log(name, await page.evaluate(() => { const s = window.__sf2.stats(); return `${s.calls} calls, ${s.triangles} triangles`; }));
  }
} finally {
  await browser?.close();
  server.kill();
}
