// Takes the pictures for tsr2manual.html out of the running game. Needs `npx vite build` first.
//   node tools/manual/pictures.mjs            all of them, into tools/manual/img/
//   node tools/manual/pictures.mjs home,toss  only these
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const only = process.argv[2]?.split(',');
const OUT = 'tools/manual/img';
const PORT = 4193;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Fly down to a runway end from `d` metres out: `side` metres off the centre line and `up` metres above it. */
const approach = (d, side, up) => `const e=s.hitsEnds().filter(x=>x.airfield==='BIKF')[0]; const st=s.state(); st.pos={x:e.x-Math.sin(e.course)*${d}+${side},y:e.y-Math.cos(e.course)*${d},z:e.z+${up}}; st.vel={x:Math.sin(e.course)*85,y:Math.cos(e.course)*85,z:-4}; st.q=s.attitude(e.course+0.02,0.03,0);`;
// name, address options, what to set up, [yaw, pitch, field of view] of the pilot's head (null: outside view)
const SHOTS = [
  ['overview', 'at=keflavik&alt=900', '', [0, -17, 76]],
  ['home', 'at=keflavik&alt=900', `s.systems.steering.set('home');`, [0, -2, 30]],
  ['runway', 'at=keflavik&alt=900', `${approach(9000, 300, 500)} s.systems.steering.set('runway');`, [0, -2, 30]],
  ['toss', 'at=keflavik&alt=300&load=strike-full', `const e=s.combat(); e.setMasterMode('ag'); const p=s.state(); const g=e.strike.ground.find(x=>!x.destroyed); const h=p.data.heading; g.pos={x:p.pos.x+Math.sin(h)*8600,y:p.pos.y+Math.cos(h)*8600,z:30}; if(!e.strike.selectedId) e.selectAgNext(1); e.strike.designatedUid=g.uid; if(!e.strike.masterArm) e.strike.toggleMaster(); s.systems.command('tossToggle',0);`, [0, -2, 30]],
  ['threats', 'at=keflavik&alt=900', `s.systems.threatMap.update=()=>{const p=s.state().pos; return [{uid:'a',symbol:'6',x:p.x+9000,y:p.y+26000,reachM:24000,fullM:24000,inside:false},{uid:'b',symbol:'11',x:p.x+14000,y:p.y-9000,reachM:20000,fullM:30000,inside:true}]};`, [0, -32, 24]],
  ['damage', 'at=keflavik&alt=900', `const e=s.combat(); for (const id of ['hyd-1','hyd-2','tank-wing-r','engine-l','avionics-bay']) e.hitPlayer(id, 400, 'test');`, [0, -17, 70]],
  ['night', 'at=keflavik&alt=900&tod=23', '', [0, -17, 70]],
];
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch { /* not up yet */ } await sleep(300); }
  for (const [name, q, js, [yaw, pitch, fov]] of SHOTS.filter((x) => !only || only.includes(x[0]))) {
    const browser = await puppeteer.launch({ protocolTimeout: 600000, executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], defaultViewport: { width: 1600, height: 900 } });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`http://localhost:${PORT}/?menu=0&cam=cockpit&hud=0&synoptic=0&wxseed=1&weather=clear&gfx=low&${q}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready && window.__sf2.frames > 4', { timeout: 170000 });
    if (js) await page.evaluate((code) => { new Function('s', code)(window.__sf2); }, js);
    await page.evaluate((y, p, f) => { const c = window.__sf2.cockpit; c.baseYaw = c.yaw = y; c.basePitch = c.pitch = p; c.fov = f; }, yaw, pitch, fov);
    const f = await page.evaluate(() => window.__sf2.frames);
    await page.waitForFunction((t) => window.__sf2.frames > t, { timeout: 200000 }, f + 8);
    await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 82 });
    console.log(name, errors.length ? errors.slice(0, 3).join(' | ') : 'ok');
    await browser.close();
  }
} finally { server.kill(); }
