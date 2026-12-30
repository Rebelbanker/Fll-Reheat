// D1 check in headless Chrome: what damage looks like. A Bear is hurt a little, badly, set on fire and blown up; then the player's own jet is
// hurt, set on fire and shot down; then the tail gunner shoots at the jet and the tracers and hits are looked at.
//   npm run build && node tools/check-damage.mjs            (pictures in ./shots/d1-*.png)
// This machine has no GPU: pictures are right, frame rates are meaningless.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PORT = 4177;
const OUT = process.env.SHOT_DIR ?? 'shots';
mkdirSync(OUT, { recursive: true });
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const fails = [];
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) fails.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await sleep(200);
  }
  throw new Error('preview server did not start');
}

try {
  await waitForServer(`http://localhost:${PORT}/`);
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,800'],
    defaultViewport: { width: 1280, height: 800 },
  });
  const errors = [];
  const open = async (extra = '', cam = 'chase', weather = 'fair') => {
    const page = await browser.newPage();
    // A clock the check can slow down (window.__slow): the explosion lasts a second, and this machine draws ten frames a second and takes a
    // good while over each picture, so the first moments are only seen at a fraction of real speed.
    await page.evaluateOnNewDocument(() => {
      const real = performance.now.bind(performance);
      let v = real();
      let last = v;
      window.__slow = 1;
      const virt = () => { const r = real(); v += (r - last) * window.__slow; last = r; return v; };
      performance.now = virt;
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => raf(() => cb(virt()));
    });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/world\/|404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.goto(`http://localhost:${PORT}/?pr=1&menu=0&at=keflavik&alt=5000&weather=${weather}&target=tu-95@10000&cam=${cam}&seed=7${extra}`, { waitUntil: 'load' });
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 180000 });
    await page.focus('canvas');
    return page;
  };
  // Put the jet `back` metres behind the Bear, `below` metres under it and `side` metres out to its right, flying along with it.
  const follow = (page, back, below, side = 0) => page.evaluate((back, below, side) => {
    const api = window.__sf2;
    const s = api.state();
    const t = api.combat().targets[0].entity;
    const sp = Math.hypot(t.vel.x, t.vel.y);
    const ux = t.vel.x / sp, uy = t.vel.y / sp;
    s.pos = { x: t.pos.x - ux * back + uy * side, y: t.pos.y - uy * back - ux * side, z: t.pos.z - below };
    s.vel = { x: ux * sp, y: uy * sp, z: 0 };
    s.q = { ...t.q };
    s.omega = { x: 0, y: 0, z: 0 };
  }, back, below, side);
  const hurt = (page, id, frac, incendiary = false) => page.evaluate((id, frac, inc) => {
    const e = window.__sf2.combat();
    const st = e.targets[0].damage.parts[id];
    const h = window.__sf2.hitTarget(0, id, st.maxHp * frac, inc);
    return h ? { hp: Math.round((100 * st.hp) / st.maxHp), fire: !!e.targets[0].damage.parts[id].burning } : null;
  }, id, frac, incendiary);
  const levels = (page) => page.evaluate(() => {
    const t = window.__sf2.combat().targets[0];
    return { destroyed: t.damage.destroyed, fall: !!t.fall, limp: !!t.limp, down: t.down, fx: t.fx ? { liftL: +t.fx.liftLeft.toFixed(2), liftR: +t.fx.liftRight.toFixed(2) } : null };
  });
  // Outside the gunner's cone (60 degrees from dead astern), so that the jet is left alone while the Bear is looked at.
  const keep = (page, ms, back = 140, below = 20, side = 260) => (async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { await follow(page, back, below, side); await sleep(300); }
  })();

  // ---- 1. A Bear, hurt a little, a lot, and burning ----
  let page = await open();
  await follow(page, 140, 20, 260);
  // The camera rides with the Bear: 55 m behind it, 12 m out to the right and 6 m above (offset in its forward, right, down axes).
  await page.evaluate(() => window.__sf2.checkCam(0, [-70, 40, -14]));
  await sleep(600);
  await page.screenshot({ path: `${OUT}/d1-bear-whole.png` });
  check(!!(await hurt(page, 'wing-l-outer', 0.45)), 'a hit on the left outer wing is taken');
  await keep(page, 5000);
  await page.screenshot({ path: `${OUT}/d1-bear-light.png` });
  await hurt(page, 'engine-li', 0.8);
  await hurt(page, 'wing-r-inner', 0.7);
  await hurt(page, 'fuel-l-inner', 0.7);
  await keep(page, 6000);
  await page.screenshot({ path: `${OUT}/d1-bear-heavy.png` });
  const heavy = await levels(page);
  check(!!heavy.fx && !heavy.destroyed, `badly hurt but still flying (${JSON.stringify(heavy.fx)}, limping: ${heavy.limp})`);
  await hurt(page, 'engine-lo', 0.9, true);
  await hurt(page, 'engine-lo', 0.5, true);
  await keep(page, 6000);
  await page.screenshot({ path: `${OUT}/d1-bear-burning.png` });
  await page.evaluate(() => { window.__slow = 0.12; });
  await hurt(page, 'fuselage-centre', 3);
  await hurt(page, 'fuel-centre', 3);
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/d1-bear-explode-0.png` });
  await sleep(2500);
  await page.screenshot({ path: `${OUT}/d1-bear-explode-1.png` });
  await sleep(4000);
  await page.screenshot({ path: `${OUT}/d1-bear-explode-2.png` });
  await page.evaluate(() => { window.__slow = 1; });
  await sleep(4000);
  await page.screenshot({ path: `${OUT}/d1-bear-explode-3.png` });
  const after = await levels(page);
  check(after.destroyed, `the Bear is destroyed (falling: ${after.fall}, down: ${after.down})`);
  await page.close();

  // ---- 2. The player's jet: hurt, burning, shot down ----
  page = await open('&paused=0&yaw=-125&pitch=6&dist=50', 'orbit', 'clear');
  await page.evaluate(() => { window.__sf2.hitPlayer('wing-l-outer', 60); window.__sf2.hitPlayer('engine-l', 130); window.__sf2.hitPlayer('tank-wing-l', 60); });
  await sleep(5000);
  await page.screenshot({ path: `${OUT}/d1-tsr2-hurt.png` });
  // Incendiary hits until something is burning.
  const burning = await page.evaluate(() => {
    const e = window.__sf2.combat();
    for (let i = 0; i < 40; i++) {
      window.__sf2.hitPlayer('tank-centre', 8, true);
      if (Object.values(e.playerDamage.parts).some((p) => p.burning)) return Object.entries(e.playerDamage.parts).filter(([, p]) => p.burning).map(([k]) => k);
    }
    return [];
  });
  check(burning.length > 0, `incendiary hits start a fire (${burning.join(', ')})`);
  await sleep(5000);
  await page.screenshot({ path: `${OUT}/d1-tsr2-fire.png` });
  const mine = await page.evaluate(() => { const e = window.__sf2.combat(); return { fx: e.playerFx && { thrust: e.playerFx.thrust, fuelLeak: e.playerFx.fuelLeakKgS }, destroyed: e.playerDamage.destroyed }; });
  check(!!mine.fx && !mine.destroyed, `the TSR-2 is hurt but alive (${JSON.stringify(mine.fx)})`);
  await page.evaluate(() => { window.__slow = 0.12; window.__sf2.hitPlayer('fuselage-mid', 4000); });
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/d1-tsr2-dead-0.png` });
  await sleep(2500);
  await page.screenshot({ path: `${OUT}/d1-tsr2-dead-1.png` });
  await sleep(4000);
  await page.screenshot({ path: `${OUT}/d1-tsr2-dead-2.png` });
  await page.evaluate(() => { window.__slow = 1; });
  await sleep(6000);
  await page.screenshot({ path: `${OUT}/d1-tsr2-dead-3.png` });
  const dead = await page.evaluate(() => ({ crashed: window.__sf2.state().crashed, destroyed: window.__sf2.combat().playerDamage.destroyed }));
  check(dead.destroyed && /Shot down/.test(dead.crashed ?? ''), `the TSR-2 is shot down (${dead.crashed})`);
  await page.close();

  // ---- 2b. What the pilot sees when hurt: the words on the 2D HUD (chase view), then the cockpit picture (there the head-up glass shows them) ----
  page = await open('&paused=0', 'chase', 'clear');
  await page.evaluate(() => {
    const api = window.__sf2;
    api.hitPlayer('engine-l', 5000);
    api.hitPlayer('hyd-1', 5000);
    api.hitPlayer('tank-wing-r', 200);
    const e = api.combat();
    for (let i = 0; i < 80 && !Object.values(e.playerDamage.parts).some((p) => p.burning); i++) api.hitPlayer('tank-centre', 8, true);
  });
  // The words are worked out every 250 ms of the page's clock, which this machine runs slowly: wait for them rather than for a fixed time.
  let words = '';
  for (let i = 0; i < 60 && !/FIRE/.test(words); i++) {
    await sleep(500);
    words = await page.evaluate(() => document.getElementById('h-warn')?.textContent ?? '');
  }
  check(/FIRE/.test(words) && /ENGINE L OUT/.test(words) && /HYD 1/.test(words), `the HUD warning line names the trouble ("${words}")`);
  await page.keyboard.press('F1'); // into the cockpit: the 2D HUD goes quiet and the head-up glass carries the words
  await sleep(2500);
  const quiet = await page.evaluate(() => document.getElementById('h-warn')?.textContent ?? '');
  check(quiet === '', `in the cockpit the 2D HUD leaves the warning line empty ("${quiet}")`);
  await page.screenshot({ path: `${OUT}/d1-cockpit-warn.png` });
  await page.close();

  // ---- 3. The tail gunner ----
  page = await open();
  await follow(page, 700, 15);
  const before = await page.evaluate(() => Object.values(window.__sf2.combat().playerDamage.parts).reduce((a, p) => a + (p.maxHp - p.hp), 0));
  let seen = 0;
  let shot = false;
  const t0 = Date.now();
  // Build D2: the gunner needs a few seconds of simulated time to lock the jet, and this machine runs the simulation slower than the clock,
  // so wait for 25 simulated seconds (or two minutes of the clock) rather than 25 clock seconds.
  const simNow = () => page.evaluate(() => window.__sf2.combat().time);
  const simStart = await simNow();
  while (Date.now() - t0 < 120000 && (await simNow()) - simStart < 25) {
    await follow(page, 700, 15);
    const st = await page.evaluate(() => ({ shells: window.__sf2.combat().shells.length, firing: !!window.__sf2.combat().targets[0].gun?.firing }));
    seen = Math.max(seen, st.shells);
    if (st.shells > 6 && !shot) { shot = true; await page.screenshot({ path: `${OUT}/d1-gunner-tracers.png` }); }
    await sleep(200);
  }
  const after3 = await page.evaluate(() => Object.values(window.__sf2.combat().playerDamage.parts).reduce((a, p) => a + (p.maxHp - p.hp), 0));
  check(seen > 0, `the gunner fired (${seen} shells in the air at most)`);
  console.log(`damage points on the TSR-2 after ${Math.round((await simNow()) - simStart)} simulated s in the cone (${Math.round((Date.now() - t0) / 1000)} s of the clock): ${Math.round(after3 - before)}`);
  await page.screenshot({ path: `${OUT}/d1-gunner-after.png` });
  await page.close();

  // ---- 4. Things on the ground: a hangar, a truck and a SAM launcher blown up (the range, 9 km south of the airfield) ----
  page = await open('&paused=0&yaw=0&pitch=15&dist=70', 'orbit', 'clear');
  const range = await page.evaluate(() => {
    const st = window.__sf2.combat().strike;
    return st.ground.filter((g) => ['hangar', 'truck', 'sam-launcher', 'tank'].includes(g.type.id)).map((g) => ({ uid: g.uid, id: g.type.id, x: g.pos.x, y: g.pos.y, z: g.pos.z }));
  });
  check(range.length >= 3, `the range has a hangar, trucks, a launcher and tanks (${range.map((r) => r.id).join(', ')})`);
  const showAt = (r, ox, oy, oz) => page.evaluate((r, ox, oy, oz) => {
    const api = window.__sf2;
    const s = api.state();
    s.pos = { x: r.x + ox, y: r.y + oy, z: r.z + oz };
    s.vel = { x: 0, y: 0, z: 0 };
    s.q = api.attitude(0, 0, 0); // facing north, towards the target
  }, r, ox, oy, oz);
  for (const kind of ['hangar', 'sam-launcher']) {
    const r = range.find((q) => q.id === kind);
    if (!r) continue;
    // Put the jet 90 m south and 40 m up, and let the orbit camera look at it across the target.
    await showAt(r, 0, -140, 45);
    await page.evaluate(() => { window.__slow = 0.12; });
    await page.evaluate((uid) => window.__sf2.combat().strike.destroyGround(uid), r.uid);
    await sleep(1500);
    await page.screenshot({ path: `${OUT}/d1-ground-${kind}-0.png` });
    await sleep(4000);
    await page.screenshot({ path: `${OUT}/d1-ground-${kind}-1.png` });
    await page.evaluate(() => { window.__slow = 1; });
    await sleep(6000);
    await page.screenshot({ path: `${OUT}/d1-ground-${kind}-2.png` });
  }
  await page.close();

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await browser.close();
} catch (e) {
  console.error(e);
  fails.push(String(e));
} finally {
  server.kill();
}
console.log(fails.length ? `${fails.length} check(s) failed` : 'all checks passed');
process.exit(fails.length ? 1 : 0);
