// Flies the first recon mission in headless Chrome by doing only what the lesson on the screen says, from the runway to the landing part.
//   npm run build && node tools/check-tutorial.mjs & PART=home PORT=4182 node tools/check-tutorial.mjs        (needs dist/world and dist/packs, copies or links)
// REAL_GPU=1 GFX=high runs it in this computer's own Chrome window. Pictures go to shots/tutorial-<step>.png and shots/civil-<n>.png.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const PART = process.env.PART ?? 'out'; // 'out': runway to the first miles; 'home': skip to the ships, then home; 'land': the touch-down; 'ships': the civilian ships
const REAL = process.env.REAL_GPU === '1'; // this computer's own Chrome and GPU, in a window
const PORT = Number(process.env.PORT ?? 4181);
const CHROME = process.env.CHROME ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');
mkdirSync('shots', { recursive: true });
const T0 = Date.now();
const failures = [];
const log = (...a) => console.log(`${Math.round((Date.now() - T0) / 1000)}s`, ...a);
const check = (ok, what) => { log(ok ? '  ok  ' : ' FAIL ', what); if (!ok) failures.push(what); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
let browser;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await wait(200); }
  browser = await puppeteer.launch(REAL ? {
    executablePath: CHROME, headless: false, defaultViewport: null, args: ['--window-size=1600,1000', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  } : {
    executablePath: CHROME, headless: 'new', defaultViewport: { width: 1280, height: 720 },
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  // Chrome reports a shader the graphics chip refuses (a black world) as a warning, so on the real GPU those count too.
  page.on('console', (m) => { const t = m.text(); if ((m.type() === 'error' && !/status of 404/.test(t)) || (REAL && /exceeds the maximum|\[Invalid /.test(t))) errors.push(t.slice(0, 400)); });
  await page.goto(`http://localhost:${PORT}/?${REAL ? '' : `pr=${process.env.PR ?? 0.35}&`}gfx=${process.env.GFX ?? 'low'}&weather=clear&synoptic=0`, { waitUntil: 'load' });
  const press = (re) => page.evaluate((s) => { const b = [...document.querySelectorAll('.fly')].find((x) => new RegExp(s).test(x.textContent) && x.offsetParent && !x.disabled); b?.click(); return !!b; }, re);
  const until = async (fn, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(250); } check(false, `in time: ${what}`); return false; };
  await page.waitForSelector('#mission .fly', { visible: true, timeout: 60000 });
  await until(() => page.evaluate(() => !document.querySelector('#mission .fly').disabled), 120000, 'the menu is ready');
  await page.evaluate(() => [...document.querySelectorAll('#mission [aria-label="Game mode"] .card')][0].click());
  await page.evaluate(() => document.querySelector('#mission .fly').click());
  await wait(800);
  await until(() => press('Launch|Fly|Take Off'), 60000, 'the briefing');
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
  await wait(1200);
  const look = () => page.evaluate(() => {
    const el = document.getElementById('tutorial');
    const s = window.__sf2.state();
    return {
      card: el && !el.hidden ? el.querySelector('p').textContent : null, head: el?.querySelector('span').textContent, turn: el?.querySelector('.tut-look').textContent,
      kias: Math.round(s.data.cas / 0.514444), agl: Math.round(s.data.altitudeAgl), wow: s.data.weightOnWheels, crashed: s.crashed, gear: s.lastInput.gearDown, flap: s.lastInput.flapSetting, t: Math.round(s.time),
    };
  });
  const fast = async (s) => { await page.evaluate((n) => window.__sf2.advance?.(n), s); await wait(350); };
  /** A steady hand for `n` seconds: holds the nose on a flight path (radians). */
  const steer = async (gamma, n) => { await page.evaluate((g, k) => { const f = window.__sf2; const s = f.state(); for (let i = 0; i < k * 10 && !s.crashed; i++) f.advance(0.1, { pitch: Math.max(-0.3, Math.min(1, (g - s.data.gamma) * 6)) }); }, gamma, n); await wait(250); };
  const key = async (k, shift = false) => { if (shift) await page.keyboard.down('Shift'); await page.keyboard.press(k); if (shift) await page.keyboard.up('Shift'); await wait(450); };
  /** Do `act` again and again until the card shows words matching `next`. */
  const step = async (name, next, act, tries = 20) => {
    let v;
    for (let i = 0; i < tries; i++) {
      v = await look();
      if (v.card && next.test(v.card) && !/Good/.test(v.head)) break;
      if (v.crashed) break;
      await act(v, i);
    }
    check(Boolean(v.card && next.test(v.card) && !v.crashed), `${name}: ${JSON.stringify(v)}`);
    await page.screenshot({ path: `shots/tutorial-${name}.png` });
    return v;
  };
  await step('00-cockpit', /Climb in/, () => wait(300));
  await step('01-power', /Full power/, (v, i) => (i % 5 === 0 ? key('Digit1') : wait(300)));
  if (PART === 'out') {
  await step('02-straight', /Keep her straight/, async (v, i) => { if (i === 0) await key('Digit8'); await fast(2); });
  await step('03-pull', /pull back gently/, () => fast(2), 40);
  await page.keyboard.down('ArrowDown');
  await step('04-gear', /Wheels up/, () => fast(1), 30);
  await page.keyboard.up('ArrowDown');
  await step('05-flaps', /Flaps up/, (v, i) => (i % 4 === 0 && v.gear ? key('KeyG') : steer(0.12, 0.7)));
  await step('06-climb', /climb to about/, (v, i) => (i % 4 === 0 && v.flap > 0 ? key('KeyV') : steer(0.12, 0.7)));
  await step('07-speed', /speed up to 300|come out of reheat/, () => steer(0.2, 3), 40);
  await step('07-reheat', /come out of reheat/, () => steer(0.02, 2), 40);
  await step('08-autopilot', /for the autopilot/, (v, i) => (i % 5 === 0 ? key('Digit9') : steer(0.02, 1)));
  await step('09-look', /Drag the mouse/, (v, i) => (i % 5 === 0 ? key('KeyA') : fast(1)));
  await step('10-low', /press K/, () => fast(4), 30);
  await step('11-cruise', /miles away/, (v, i) => (i % 5 === 0 ? key('KeyK') : fast(1)));
  await fast(20);
  await page.screenshot({ path: 'shots/tutorial-11b-low-level.png' });
  } else if (PART === 'home') {
  await key('Digit8');
  await step('12-photograph', /gold marker/, (v, i) => (i % 8 === 0 ? key('KeyN', true) : wait(500)), 30);
  await key('KeyA');
  await step('13-home', /shows the way home/, () => fast(8), 60);
  await step('14-go-home', /skips the/, (v, i) => (i % 5 === 0 ? key('Slash') : fast(1)));
  await step('15-slow', /Slow down/, (v, i) => (i % 12 === 0 ? key('KeyN', true) : fast(1)), 40);
  await key('Digit0');
  await step('16-wheels', /Wheels down/, () => fast(2), 30);
  await step('17-flaps', /Flaps all the way/, (v, i) => (i % 5 === 0 ? key('KeyG') : fast(1)));
  await step('18-approach', /in the circle/, (v, i) => (i % 3 === 0 && v.flap < 2 ? key('KeyF') : fast(0.5)));
  } else if (PART === 'land') {
  await key('Digit8');
  await fast(2);
  await key('KeyF');
  // Put it on the slope three miles out, then the autopilot takes it down and hands over at 200 ft.
  await page.evaluate(() => {
    const f = window.__sf2; const s = f.state();
    const e = f.hitsEnds()[0]; const back = 5500;
    s.pos.x = e.x - Math.sin(e.course) * back; s.pos.y = e.y - Math.cos(e.course) * back; s.pos.z = e.z + 300;
    s.vel.x = Math.sin(e.course) * 82; s.vel.y = Math.cos(e.course) * 82; s.vel.z = -4;
    Object.assign(s.q, f.attitude(e.course, 0.08, 0));
  });
  for (let i = 0; i < 40; i++) {
    const n = Number((await look()).head?.match(/(\d+) of/)?.[1]);
    if (n >= 20) break;
    await page.evaluate(() => [...document.querySelectorAll('#tutorial button')].find((x) => /Skip/.test(x.textContent))?.click());
    for (let k = 0; k < 20 && Number((await look()).head?.match(/(\d+) of/)?.[1]) === n; k++) await wait(80);
  }
  for (let i = 0; i < 4 && (await page.evaluate(() => window.__sf2.systems.steering.mode)) !== 'runway'; i++) await key('Slash');
  if (!(await page.evaluate(() => window.__sf2.systems.d.autopilot.mode === 'cruise'))) await key('KeyA');
  await key('KeyU', true);
  await page.evaluate(() => { const f = window.__sf2; for (let i = 0; i < 400 && f.state().data.altitudeAgl > 66 && !f.state().crashed; i++) f.advance(0.5); });
  for (let i = 0; i < 15 && !/Your landing/.test((await look()).card ?? ''); i++) await wait(150);
  await key('KeyP'); // the clock stands still for the picture
  await step('19-touch-down', /Your landing/, () => wait(300), 3);
  await page.evaluate(() => { // a steady hand and a gentle flare
    const f = window.__sf2; const s = f.state();
    for (let i = 0; i < 400 && !s.data.weightOnWheels && !s.crashed; i++) {
      const want = -0.012 - 0.04 * Math.min(1, s.data.altitudeAgl / 30);
      f.advance(0.1, { pitch: Math.max(-0.3, Math.min(1, (want - s.data.gamma) * 14)) });
    }
  });
  await key('KeyP');
  await key('Digit0');
  await fast(1);
  await step('20-stop', /Hold B for the brakes/, () => fast(0.3), 15);
  await key('Space', true);
  } else {
  // Civilian ships: go and look at two of them, then sink one.
  const ships = await page.evaluate(() => window.__sf2.combat().strike.ground.filter((g) => g.type.id.startsWith('civ-')).map((g) => [g.uid, g.type.name, g.trueName, Math.round(g.pos.x / 1000), Math.round(g.pos.y / 1000)]));
  check(ships.length > 8 && ships.every((x) => x[1] === 'Unidentified ship'), `ships at sea: ${JSON.stringify(ships)}`);
  await page.evaluate(() => [...document.querySelectorAll('#tutorial button')].find((x) => /Turn off/.test(x.textContent)).click());
  await key('Digit8');
  const beside = (uid, back, up) => page.evaluate((u, b, h) => {
    const f = window.__sf2; const s = f.state(); const g = f.combat().strike.ground.find((x) => x.uid === u); const hdg = 0.6;
    s.pos.x = g.pos.x - Math.sin(hdg) * b; s.pos.y = g.pos.y - Math.cos(hdg) * b; s.pos.z = h;
    s.vel.x = Math.sin(hdg) * 150; s.vel.y = Math.cos(hdg) * 150; s.vel.z = 0;
    Object.assign(s.q, f.attitude(hdg, 0.05, 0)); s.lastInput.gearDown = false;
    f.combat().strike.designatedUid = u; f.advance(0.2);
  }, uid, back, up);
  const facts = (uid) => page.evaluate((u) => { const e = window.__sf2.combat(); const g = e.strike.ground.find((x) => x.uid === u); return { name: g.type.name, dead: g.destroyed, picked: e.strike.designatedUid, radar: e.radar.contacts.filter((c) => c.civil).length, sel: e.radar.selectedId, said: document.body.innerText.match(/[^\n]*(civilian|do not know that ship)[^\n]*/gi) }; }, uid);
  const one = ships.find((x) => x[0].startsWith('civ-trawler'))[0]; const two = ships.find((x) => x[0].startsWith('civ-coaster'))[0];
  await beside(one, 30000, 900); await fast(1.5); await wait(1500);
  const far = await facts(one);
  check(far.name === 'Unidentified ship' && far.radar > 0, `far off: ${JSON.stringify(far)}`);
  await page.screenshot({ path: 'shots/civil-1-far.png' });
  for (const [uid, n] of [[one, 'trawler'], [two, 'coaster']]) {
    await beside(uid, 700, 60); await fast(1.2); await wait(1200);
    const near = await facts(uid);
    check(/Trawler|Coaster/.test(near.name), `close by: ${JSON.stringify(near)}`);
    await key('F8'); await wait(500); await page.evaluate(() => window.__sf2.perfReset()); await wait(REAL ? 4000 : 1000);
    log('frames by the ship:', JSON.stringify(await page.evaluate(() => window.__sf2.perf())).slice(0, 300));
    await page.screenshot({ path: `shots/civil-2-${n}.png` });
    await key('Digit1');
  }
  await beside(one, 3000, 300);
  await page.evaluate((u) => { const st = window.__sf2.combat().strike; const g = st.ground.find((x) => x.uid === u); g.damage = 1; g.destroyed = true; st.h.emit({ kind: 'groundKill', uid: u, name: g.type.name, pos: { ...g.pos }, burns: true }); }, one);
  await fast(1.5); await wait(1500);
  const after = await facts(one);
  check(after.dead && JSON.stringify(after.said).includes('ivilian ship'), `sunk: ${JSON.stringify(after)}`);
  await page.screenshot({ path: 'shots/civil-3-sunk.png' });
  }
  if (PART !== 'ships') {
  // The two buttons and the switch in the H menu.
  await page.evaluate(() => [...document.querySelectorAll('#tutorial button')].find((b) => /Turn off/.test(b.textContent)).click());
  await wait(600);
  check(await page.evaluate(() => document.getElementById('tutorial').hidden && localStorage.getItem('sf2-flight-tutorial') === 'off'), 'Turn off takes the card away and is remembered');
  await key('KeyH');
  await page.screenshot({ path: 'shots/tutorial-19-help.png' });
  await page.evaluate(() => document.querySelector('.tut-switch input').click());
  await key('KeyH');
  await wait(600);
  check((await look()).card !== null, 'the H menu brings it back');
  }
  check(errors.length === 0, `no errors ${errors.slice(0, 3).join(' | ')}`);
} catch (e) { check(false, String(e)); } finally {
  await browser?.close();
  server.kill();
}
console.log(failures.length ? `${failures.length} FAILED` : 'all good');
process.exit(failures.length ? 1 : 0);
