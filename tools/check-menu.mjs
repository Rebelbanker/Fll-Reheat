// Clicks through the quick-start screen in headless Chrome, like a person would, and checks the game starts the way the choices say.
//   npm run build && node tools/check-menu.mjs            (checks ./dist through a local server)
//   SHOT_DIST=dist-menu node tools/check-menu.mjs          (another build folder)
//   CHECK_FILE=Play-Full-Reheat.html node tools/check-menu.mjs   (the single-file game, opened from disk)
// Pictures go to shots/menu-*.png. Needs the whole-country world folder for the "in the air" part.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 4175;
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const OUT = 'shots';
const FILE = process.env.CHECK_FILE ? resolve(process.env.CHECK_FILE) : null;
const PLACE = process.env.PLACE ?? 'hekla';
mkdirSync(OUT, { recursive: true });

const failures = [];
const check = (ok, what) => { console.log(ok ? '  ok  ' : ' FAIL ', what); if (!ok) failures.push(what); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const waitForServer = async (url, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    try { if ((await fetch(url)).ok) return; } catch {}
    if (Date.now() - t0 > ms) throw new Error('preview server did not start');
    await wait(300);
  }
};

const server = FILE ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore' });
let browser;
try {
  if (server) await waitForServer(`http://localhost:${PORT}/`);
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,900'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const base = FILE ? `file://${FILE}` : `http://localhost:${PORT}/`;

  // ---- 1. The screen appears, the world loads behind it, Fly becomes available ----
  await page.goto(`${base}?pr=1`, { waitUntil: 'load' });
  await page.waitForSelector('#mission .fly', { visible: true, timeout: 30000 });
  await page.waitForFunction(() => { const b = document.querySelector('#mission .fly'); return b && !b.disabled; }, { timeout: 180000 });
  check(true, 'the quick-start screen shows and the Fly button becomes available once the world has loaded');
  await page.screenshot({ path: `${OUT}/menu-1-default.png` });
  const cards = await page.evaluate(() => ({
    weather: document.querySelectorAll('#mission [aria-label="Weather"] .card').length,
    places: document.querySelectorAll('#mission [aria-label="Place"] .card').length,
    airVisible: !document.querySelector('#mission .airblock').hidden,
    selected: [...document.querySelectorAll('#mission .card.on .ctitle')].map((e) => e.textContent),
  }));
  check(cards.weather === 6, `six weather cards (${cards.weather})`);
  check(cards.places === 11, `eleven start places (${cards.places})`);
  check(!cards.airVisible, 'the place and height choices are hidden until "In the air" is picked');
  console.log('   default selection:', cards.selected.join(' | '));

  // ---- 2. Click through: storm, in the air, a place, 5,000 ft, full fuel, fast graphics ----
  const click = async (group, title) => {
    const ok = await page.evaluate((g, t) => {
      const card = [...document.querySelectorAll(`#mission [aria-label="${g}"] .card`)].find((c) => c.querySelector('.ctitle').textContent === t);
      if (!card || card.disabled) return false;
      card.click();
      return true;
    }, group, title);
    check(ok, `clicked ${group} → ${title}`);
  };
  await click('Weather', 'Atlantic storm');
  await click('Start', 'In the air');
  const placeName = await page.evaluate((id) => id, PLACE);
  const names = { hekla: 'Hekla', keflavik: 'Keflavik airfield', reykjavik: 'Reykjavik', thingvellir: 'Thingvellir' };
  await click('Place', names[placeName] ?? placeName);
  await click('Height', '5,000 ft');
  await click('Fuel', 'Full');
  await click('Graphics', 'Fast');
  check(await page.evaluate(() => !document.querySelector('#mission .airblock').hidden), 'the place and height choices appear for an air start');
  await page.evaluate(() => document.querySelector('#mission .sheet').scrollTo(0, 0));
  await page.screenshot({ path: `${OUT}/menu-2-chosen.png` });
  await page.evaluate(() => document.querySelector('#mission .sheet').scrollTo(0, 99999));
  await page.screenshot({ path: `${OUT}/menu-3-bottom.png` });

  // ---- 3. Fly ----
  await page.click('#mission .fly');
  await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
  await wait(2500);
  const info = await page.evaluate(() => {
    const s = window.__sf2.state();
    const w = window.__sf2.weather.info();
    return { mission: window.__sf2.mission, weather: w.label, agl: s.data.altitudeAgl, msl: s.data.altitudeMsl, cas: s.data.cas, tas: s.data.tas, fuel: s.fuelKg, gear: s.gearPos, crashed: s.crashed, wow: s.data.weightOnWheels, time: s.time, ground: window.__sf2.groundAt(s.pos.x, s.pos.y), stats: window.__sf2.stats() };
  });
  console.log('   in flight:', JSON.stringify({ ...info, stats: undefined }));
  check(info.mission.weather === 'storm' && info.mission.start === 'air' && info.mission.place === PLACE && info.mission.altitudeFt === 5000 && info.mission.fuel === 'full' && info.mission.graphics === 'fast', 'the game started with the choices made on the screen');
  check(info.weather.toLowerCase().includes('storm'), `the weather is the storm (${info.weather})`);
  check(!info.wow && info.crashed === null, 'the aircraft is in the air and has not crashed');
  check(info.gear === 0, 'gear is up');
  check(info.fuel > 11000, `fuel is full (${Math.round(info.fuel)} kg)`);
  check(info.agl > 1000 && info.agl < 4000, `about the height asked for (${Math.round(info.agl / 0.3048)} ft above the ground)`);
  check(info.stats.trees === null, 'the Fast level turned the trees off');
  await page.screenshot({ path: `${OUT}/menu-4-flying.png` });

  // ---- 4. Esc asks, N keeps flying, Esc then Y shows the debrief, and Enter goes back to the screen with the last choices still selected ----
  await page.keyboard.press('Escape');
  // The software renderer draws a frame every few seconds, and keys are handled once per frame, so allow plenty of time.
  await page.waitForSelector('#endmission .box', { visible: true, timeout: 120000 });
  check(true, 'Esc asks whether to end the flight');
  await page.screenshot({ path: `${OUT}/menu-5-end-question.png` });
  await page.keyboard.press('KeyN');
  await wait(300);
  check(await page.evaluate(() => document.getElementById('endmission').hidden), 'N keeps flying');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#endmission .box', { visible: true, timeout: 120000 });
  await page.keyboard.press('KeyY');
  await page.waitForSelector('.debrief-box', { visible: true, timeout: 60000 });
  await page.screenshot({ path: `${OUT}/menu-5b-debrief.png` });
  await Promise.all([page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }), page.keyboard.press('Enter')]);
  await page.waitForSelector('#mission .fly', { visible: true, timeout: 30000 });
  const again = await page.evaluate(() => [...document.querySelectorAll('#mission .card.on .ctitle')].map((e) => e.textContent));
  console.log('   back on the screen, selected:', again.join(' | '));
  check(again.includes('Atlantic storm') && again.includes('In the air') && again.includes('Full') && again.includes('Fast'), 'back on the screen with the last choices remembered');
  await page.screenshot({ path: `${OUT}/menu-6-back.png` });

  check(errors.length === 0, errors.length ? `no errors (got: ${errors.slice(0, 3).join(' | ')})` : 'no errors in the console');
} catch (e) {
  console.error(e);
  failures.push(String(e));
} finally {
  await browser?.close();
  server?.kill();
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
