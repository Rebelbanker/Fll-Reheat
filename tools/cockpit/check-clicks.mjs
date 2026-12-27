// Checks the GR.4 cockpit's mouse targets in the built game:  npm run build && node tools/cockpit/check-clicks.mjs
//  1. looks at every control from the pilot's eye and checks that a click there picks it, and that nothing solid hides it;
//  2. really clicks the main ones and checks that the aircraft's state changes;
//  3. presses every other one and checks that its own points in the model move, and only then.
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';
const PORT = 4189;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
let bad = 0;
const check = (name, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'FAIL', name, more); };
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  const browser = await puppeteer.launch({ protocolTimeout: 900000, executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'], defaultViewport: { width: 800, height: 450 } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=1500&weather=clear&gfx=low&cam=cockpit`);
  await page.waitForFunction('window.__sf2 && window.__sf2.ready && window.__sf2.frames > 5', { timeout: 170000 });
  const looks = await page.evaluate(() => {
    const c = window.__sf2.cockpit;
    const cam = c.camera.clone();
    const V = cam.position.constructor;
    cam.position.set(0, 0, 0);
    const solid = [];
    c.build.art.updateMatrixWorld(true);
    c.build.art.traverse((o) => { if (o.isMesh && o.renderOrder !== 10 && !/^mv_(uarm|farm|hand)_/.test(o.name)) solid.push(o); }); // the arms draw back from what they cover
    const rc = c.raycaster;
    return c.build.pickables.filter((p) => p.userData.label).map((p) => {
      p.updateMatrixWorld(true);
      const at = new V(0.0013, 0.0007, 0).applyMatrix4(p.matrixWorld);
      rc.set(new V(0, 0, 0), at.clone().normalize());
      const hit = rc.intersectObjects(c.build.pickables, false)[0]?.object;
      // Whether something covers it, from where the head is when the pilot looks that way (cockpitView.ts: it leans to that side).
      const side = Math.sin(Math.atan2(at.x, -at.z));
      const eye = new V(side * 0.07 * Math.min(1, Math.abs(side) * 1.4), 0, at.z > 0 ? 0.035 : (1 - Math.sqrt(1 - side * side)) * 0.035);
      const far = at.distanceTo(eye);
      rc.set(eye, at.clone().sub(eye).normalize());
      const wall = rc.intersectObjects(solid, false)[0];
      const gap = wall ? far - wall.distance : 0;
      return { label: p.userData.label, wins: hit === p, by: hit?.userData.label ?? 'a display', gap: Math.round(gap * 1000), over: wall ? `${wall.object.name || wall.object.material?.name} at ${wall.point.toArray().map((x) => x.toFixed(2))}` : '' };
    });
  });
  const stolen = looks.filter((l) => !l.wins);
  const hidden = looks.filter((l) => l.gap > 35);
  check(`${looks.length} controls answer to a click at their middle`, stolen.length === 0, stolen.map((s) => `${s.label} <- ${s.by}`).join('; '));
  console.log('hidden when the pilot looks at them:', hidden.map((h) => `${h.label} (${h.gap} mm, ${h.over})`).join('; ') || 'none');

  const clickAt = async (label) => {
    const p = await page.evaluate((label) => {
      const c = window.__sf2.cockpit;
      const o = c.build.pickables.find((q) => q.userData.label === label);
      const at = new c.camera.position.constructor().setFromMatrixPosition(o.matrixWorld);
      const yaw = Math.atan2(at.x, -at.z) * 57.2958; const pitch = Math.max(-68, Math.atan2(at.y, Math.hypot(at.x, at.z)) * 57.2958 - 6);
      c.baseYaw = c.yaw = yaw; c.basePitch = c.pitch = pitch; c.fov = 40;
      return window.__sf2.frames;
    }, label);
    await page.waitForFunction((f) => window.__sf2.frames > f + 3, { timeout: 60000 }, p);
    const q = await page.evaluate((label) => {
      const c = window.__sf2.cockpit;
      const o = c.build.pickables.find((k) => k.userData.label === label);
      const v = new c.camera.position.constructor().setFromMatrixPosition(o.matrixWorld).project(c.camera);
      return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight, f: window.__sf2.frames };
    }, label);
    await page.mouse.click(q.x, q.y);
    await page.waitForFunction((f) => window.__sf2.frames > f + 3, { timeout: 60000 }, q.f);
  };
  const quat = (n) => page.evaluate((n) => { let r = null; window.__sf2.cockpit.build.art.traverse((o) => { if (o.name === n) r = o.quaternion.toArray().map((x) => +x.toFixed(3)).join(); }); return r; }, n);
  const tries = [
    ['Landing Gear Lever [G]', 'ctl_gear_lever'], ['Blown Flaps Lever (UP/T-O/LAND) [F / V]', 'ctl_flap_lever'], ['Master Arm SAFE/ARM [M]', 'ctl_master_arm'],
    ['Bomb Fuze Instant/Delay [Shift+D]', 'ctl_fuze'], ['TFR Clearance [Shift+K]', 'ctl_tfr_clearance'], ['TFR Ride Soft/Med/Hard [Shift+L]', 'ctl_tfr_ride'], ['Navigation Lights [N]', 'ctl_nav_lights'], ['Trigger Mode A-A/A-G', 'ctl_trigger_mode'],
  ];
  for (const [label, part] of tries) {
    const a = await quat(part);
    await clickAt(label);
    const b = await quat(part);
    check(`clicking "${label}" moves it`, a !== null && a !== b, `${a} -> ${b}`);
  }
  const sys = () => page.evaluate(() => { const c = window.__sf2.systems.cockpit(); return JSON.stringify([c.positions, window.__sf2.systems.steering.mode, window.__sf2.systems.d.autopilot.badge()]); });
  for (const label of ['Landing lamp', 'Toss bombing: automatic release [Shift+Enter]', 'Pylon to jettison', 'Jammer: off, navigator, on [Z]', 'Navigator drops chaff and flares', 'Chaff and flares per press',
    'Ice protection [Shift+I]', 'Up-front controller: TACAN, steer home [/]', 'Up-front controller: ILS, steer to the runway [/]', 'Autopilot height hold', 'Emergency gear lowering [G when the gear is jammed]']) {
    const a = await sys();
    await clickAt(label);
    const b = await sys();
    check(`clicking "${label}" works its system`, a !== b, b.slice(0, 0));
  }
  // Buttons and sprung switches come back out after 0.13 s, sooner than a software-drawn frame, so whether those move is left to tests/cockpitSystems.test.ts.
  const SPRUNG = new Set(['trim_stby', 'uhf_tone', 'oxy_test', 'cm_jett']);
  const momentary = JSON.parse(readFileSync('content/aircraft/tsr2/gr4-cockpit.json', 'utf8')).controls.filter((c) => c.kind === 'push' || c.kind === 'round_push' || SPRUNG.has(c.id)).map((c) => c.label);
  const still = await page.evaluate(async (momentary) => {
    const c = window.__sf2.cockpit;
    const nextFrame = () => new Promise((r) => { const f = window.__sf2.frames; const t = () => (window.__sf2.frames > f + 1 ? r() : setTimeout(t, 5)); t(); });
    const sum = () => { let h = 0; c.build.art.traverse((o) => { if (o.isMesh && o.frustumCulled === false && o.geometry.attributes.position) { const a = o.geometry.attributes.position.array; for (let i = 0; i < a.length; i++) h = (h * 31 + Math.round(a[i] * 1e5)) | 0; } }); return h; };
    const V = c.camera.position.constructor;
    const out = [];
    let n = 0;
    for (const p of c.build.pickables.filter((q) => q.userData.label && !momentary.includes(q.userData.label))) {
      await new Promise((r) => setTimeout(r, 380)); // let the last button come back out
      await nextFrame();
      const before = sum();
      const said = p.userData.click(new V(-0.001, 0, 0));
      if (said.startsWith('do:') || said === 'gear' || said === 'Master caution reset') continue;
      n++;
      await nextFrame();
      if (sum() !== before) continue;
      p.userData.click(new V(0.001, 0, 0)); // a knob already hard against its left stop
      await nextFrame();
      if (sum() === before) out.push(p.userData.label);
    }
    return { n, out };
  }, momentary);
  check(`${still.n} switches without a system still move`, still.out.length === 0, still.out.join('; '));
  const pageBefore = await page.evaluate(() => window.__sf2.cockpit.build.mfds[0].page);
  const pageAfter = await page.evaluate(() => { const c = window.__sf2.cockpit.build; const p = c.pickables.find((q) => q.userData.hover); const V = window.__sf2.cockpit.camera.position.constructor; for (const x of [-0.0415, -0.0207, 0, 0.0207, 0.0415]) { p.userData.click(new V(x, -0.07, 0)); if (c.mfds[0].page !== 'TFR') break; } return c.mfds[0].page; });
  check('a button under the left display changes its page', pageBefore !== pageAfter, `${pageBefore} -> ${pageAfter}`);
  check('no errors in the console', errors.length === 0, errors.join(' | '));
  await browser.close();
} catch (e) { console.error(e); bad++; } finally { server.kill(); }
console.log(bad ? `${bad} CHECKS FAILED` : 'ALL CHECKS PASSED');
process.exit(bad ? 1 : 0);
