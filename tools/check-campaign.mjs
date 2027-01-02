// Plays the campaign loop in headless Chrome, like a person would: menu, briefing, runway, end of flight, debrief, next mission.
//   npm run build && node tools/check-campaign.mjs            (from the first mission)
//   STAGE=stage-3-beachhead node tools/check-campaign.mjs     (from a later stage, see DEV_CAMPAIGN_STAGES)
//   SORTIES=2 node tools/check-campaign.mjs                   (how many missions to go through)
//   SAVE=/tmp/war.json MISSION='Convoy Cover' node tools/check-campaign.mjs   (from a saved war, and the mission whose card says this)
//   KILL='^amp-sam-' HITS=2 node tools/check-campaign.mjs     (destroy that many units with such ids before going home, to see a debrief with hits)
//   PACK=oslo-1986 ...                                         (another campaign: one of the game's or of a mod in mods/)
//   FLY=60 ...                                                (fly straight on for that many seconds first)
// Pictures go to shots/campaign-*.png. Needs dist/world (a copy or link of the world folder).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const STAGE = process.env.STAGE ?? '';
const SAVE = process.env.SAVE ? readFileSync(process.env.SAVE, 'utf8') : null;
const MISSION = process.env.MISSION ?? '';
const KILL = process.env.KILL ?? '';
const FLY = Number(process.env.FLY ?? 0);
const HITS = Number(process.env.HITS ?? 2);
// DEAD=3000,153400: in an exercise, be shot down, and come back alive at that place.
const DEAD = process.env.DEAD ?? '';
const PACK = process.env.PACK ?? '';
const NAME = process.env.NAME ?? (STAGE || PACK || 'start');
const SORTIES = Number(process.env.SORTIES ?? 1);
const PORT = Number(process.env.PORT ?? 4176);
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const tag = `shots/campaign-${NAME}`;
mkdirSync('shots', { recursive: true });

const failures = [];
const T0 = Date.now();
const check = (ok, what) => { console.log(`${Math.round((Date.now() - T0) / 1000)}s`, ok ? '  ok  ' : ' FAIL ', what); if (!ok) failures.push(what); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort', '--outDir', process.env.SHOT_DIST ?? 'dist'], { stdio: 'ignore' });
let browser;
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${PORT}/`)).ok) break; } catch {} await wait(300); }
  browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('error', (e) => console.log('   page crash:', String(e)));
  page.on('pageerror', (e) => errors.push(String(e)));
  const missing = new Set();
  page.on('response', (r) => { if (r.status() === 404) missing.add(new URL(r.url()).pathname); });
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(m.text()); });
  const saved = () => page.evaluate((pack) => {
    for (const k of Object.keys(localStorage)) {
      try { const v = JSON.parse(localStorage.getItem(k)); if (v?.fronts && v?.turn && (!pack || v.packId === pack)) return { turn: v.turn, hours: v.elapsedHours, status: v.status, flown: v.score.sortiesFlown }; } catch {}
    }
    return null;
  }, PACK);
  const flyReady = async () => {
    await page.waitForSelector('#mission .fly', { visible: true, timeout: 60000 });
    await page.waitForFunction(() => { const b = document.querySelector('#mission .fly'); return b && !b.disabled; }, { timeout: 180000 });
  };
  const shot = (name) => page.screenshot({ path: `${tag}-${name}.png` });

  await page.goto(`http://localhost:${PORT}/?pr=0.35&gfx=low${STAGE ? `&stage=${STAGE}` : ''}`, { waitUntil: 'load' });
  if (SAVE) {
    await page.evaluate((s) => { const id = JSON.parse(s).packId; localStorage.setItem(`sf2.campaign.v5${id ? `.${id}` : ''}`, s); }, SAVE);
    await page.reload({ waitUntil: 'load' });
  }
  for (let n = 1; n <= SORTIES; n++) {
    if (PACK && n === 1) {
      await page.waitForSelector(`#mission [data-pack="${PACK}"]`, { timeout: 60000 });
      await page.click(`#mission [data-pack="${PACK}"]`);
    }
    await flyReady();
    await page.evaluate(() => [...document.querySelectorAll('#mission [aria-label="Game mode"] .card')][0].click());
    await page.evaluate(() => { const c = [...document.querySelectorAll('#mission [aria-label="Graphics"] .card')].find((x) => /Fast|Low/.test(x.textContent)); c?.click(); });
    await shot(`${n}a-menu`);
    await page.evaluate(() => { document.querySelector('#mission .forecast-panel')?.scrollIntoView(); });
    await shot(`${n}b-forecast`);
    if (MISSION && n === 1) {
      const got = await page.evaluate((m) => { const c = [...document.querySelectorAll('#mission .card')].find((x) => x.textContent.includes(m)); c?.click(); return !!c; }, MISSION);
      check(got, `the mission "${MISSION}" is on the board`);
      await wait(500);
      await shot(`${n}b2-picked`);
    }
    const before = await saved();
    console.log('   menu:', await page.evaluate(() => document.querySelector('#mission .fly').textContent), JSON.stringify(before));

    await page.evaluate(() => document.querySelector('#mission .fly').click());
    await page.waitForFunction(() => [...document.querySelectorAll('.fly')].some((b) => /Launch|Fly|Take Off/.test(b.textContent) && b.offsetParent), { timeout: 60000 });
    await wait(500);
    await shot(`${n}c-briefing`);
    const words = await page.evaluate(() => (document.querySelector('#mission')?.innerText ?? '').split(/\s+/).length);
    console.log('   briefing words on the page:', words);
    await page.evaluate(() => [...document.querySelectorAll('.fly')].find((b) => /Launch|Fly|Take Off/.test(b.textContent) && b.offsetParent).click());
    await page.waitForFunction('window.__sf2 && window.__sf2.ready', { timeout: 240000 });
    await wait(1500);
    const s = await page.evaluate(() => { const x = window.__sf2.state(); return { agl: x.data.altitudeAgl, speed: x.data.groundSpeed, wow: x.data.weightOnWheels, crashed: x.crashed, throttle: x.throttle }; });
    check(s.wow && s.speed < 1 && s.crashed === null, `the flight starts standing on the runway ${JSON.stringify(s)}`);
    await shot(`${n}d-runway`);

    // Throttle up: the brake must let go by itself. Then skip to the target area, as most players will.
    await page.keyboard.press('Digit8');
    await wait(1500);
    await page.evaluate(() => { window.__sf2.advance?.(6); });
    await page.waitForFunction(() => window.__sf2.state().data.groundSpeed > 8, { timeout: 30000 }).then(() => check(true, 'full power lets the brake go and the jet rolls'), () => check(false, 'full power lets the brake go and the jet rolls'));
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyN'); await page.keyboard.up('Shift');
    await page.waitForFunction(() => !window.__sf2.state().data.weightOnWheels, { timeout: 90000 });
    await wait(4000);
    await shot(`${n}d2-target-area`);
    console.log('   ships near:', await page.evaluate(() => {
      const e = window.__sf2.combat(), p = window.__sf2.state().pos, km = (q) => Math.round(Math.hypot(q.x - p.x, q.y - p.y) / 1000);
      const near = (l) => l.sort((a, b) => a[1] - b[1]).slice(0, 8).map((x) => x.join(' ')).join(', ');
      return `${near(e.strike.ground.filter((g) => g.type.kind === 'ship').map((g) => [g.type.id, km(g.pos), 'km']))} | flying: ${near(e.targets.map((t) => [t.data.id, km(t.entity.pos), 'km']))}`;
    }));
    await page.keyboard.press('F7');
    await wait(2500);
    await shot(`${n}d3-ground-camera`);

    if (FLY) {
      for (let t = 0; t < FLY; t += 5) { await page.evaluate(() => { window.__sf2.advance?.(5); }); await wait(120); }
      await shot(`${n}d4-flown-on`);
      console.log('   after that:', await page.evaluate(() => { const e = window.__sf2.combat(); return JSON.stringify({ out: e.playerOut, crashed: window.__sf2.state().crashed, air: e.targets.filter((t) => t.team === 'red' || t.calledDead || t.down || t.fall).map((t) => `${t.data.id}${t.calledDead ? ' called dead' : ''}${t.down ? ' down' : ''}${t.fall ? ' falling' : ''}`) }); }));
    }
    if (DEAD) {
      // An exercise: shot down on paper, the roll, back at the edge of the range and alive again.
      const play = async (sec) => { for (let t = 0; t < sec; t++) { await page.evaluate(() => { window.__sf2.advance?.(1); }); await wait(120); } };
      const out = () => page.evaluate(() => window.__sf2.combat().playerOut);
      await page.evaluate(() => { const e = window.__sf2.combat(); e.hitPlayer(Object.keys(e.playerDamage.parts)[0], 9999, e.targets.find((t) => t.team === 'red')?.id ?? 'AIM-9L'); });
      check(await out() && await page.evaluate(() => !window.__sf2.state().crashed), 'shot down on paper, and the jet is whole');
      await play(11);
      await shot(`${n}d5-dead`);
      await page.keyboard.down('ArrowRight'); await play(8); await page.keyboard.up('ArrowRight');
      await play(25);
      await shot(`${n}d6-leaving`);
      const at = DEAD.split(',').map(Number);
      await page.evaluate(([x, y]) => { const s = window.__sf2.state(); s.pos.x = x; s.pos.y = y; s.pos.z = 6000; s.fuelKg = 12000; }, at);
      await play(3);
      check(!(await out()), 'alive again at the edge of the range');
      await shot(`${n}d7-back`);
      console.log('   radio:', await page.evaluate(() => JSON.stringify(window.__sf2.log?.().entries?.filter((e) => /Range|RANGE|WSO|NAV/.test(JSON.stringify(e))).slice(-14).map((e) => e.text ?? e.message ?? e))));
    }
    if (KILL) {
      const hit = await page.evaluate((re, n) => { const g = window.__sf2.combat().strike; return g.ground.filter((x) => !x.destroyed && new RegExp(re).test(x.uid)).slice(0, n).map((x) => (g.destroyGround(x.uid), x.uid)); }, KILL, HITS);
      check(hit.length > 0, `destroyed for the check: ${hit.join(', ')}`);
      await wait(2500);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('#endmission .box', { visible: true, timeout: 120000 });
    await page.keyboard.press('KeyY');
    await page.waitForFunction(() => [...document.querySelectorAll('.fly.small')].some((b) => b.offsetParent), { timeout: 60000 });
    await wait(300);
    await shot(`${n}e-debrief`);
    console.log('   debrief says:', await page.evaluate(() => document.querySelector('.debrief-top')?.innerText.replace(/\s*\n\s*/g, ' | ')));
    check(await page.evaluate(() => document.querySelectorAll('.debrief-tab').length === 2), 'the debrief has two tabs, the result and the replay');
    await page.keyboard.press('ArrowRight');
    await wait(1200);
    await shot(`${n}f-debrief-replay`);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    check(await page.evaluate(() => !document.getElementById('endmission').hidden && document.querySelector('.debrief-tab').getAttribute('aria-selected') === 'true'), 'arrows go through the tabs, and the space bar does not close the debrief');
    const after = await saved();
    check(after && after.flown >= 1 && (!before || after.hours > before.hours), `the campaign moved on ${JSON.stringify(after)}`);
    const label = await page.evaluate(() => { const b = [...document.querySelectorAll('.fly.small')].find((x) => x.offsetParent); return b.textContent; });
    console.log('   debrief button:', label);
    await Promise.all([page.waitForNavigation({ waitUntil: 'load', timeout: 60000 }), page.evaluate(() => [...document.querySelectorAll('.fly.small')].find((x) => x.offsetParent).click())]);
  }
  await flyReady();
  await shot('z-next');
  // The screens after a draw, by marking the saved war as ended.
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) {
      try { const v = JSON.parse(localStorage.getItem(k)); if (v?.fronts && v?.turn) { v.status = 'stalemate'; v.statusReason = 'CEASEFIRE. After six days both sides stop where they stand.'; v.hostilitiesOpen = true; localStorage.setItem(k, JSON.stringify(v)); } } catch {}
    }
  });
  await page.goto(`http://localhost:${PORT}/?pr=0.35&gfx=low`, { waitUntil: 'load' });
  await flyReady();
  await page.evaluate(() => { document.querySelector('#mission .forecast-panel')?.scrollIntoView(); });
  await shot('z-ceasefire');
  if (missing.size) console.log('   files not in this copy:', [...missing].slice(0, 12).join(' '));
  check(errors.length === 0, errors.length ? `no errors (got: ${errors.slice(0, 4).join(' | ')})` : 'no errors in the console');
} catch (e) {
  console.error(e);
  failures.push(String(e));
} finally {
  await browser?.close();
  server.kill();
}
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
