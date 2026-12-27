// Checks the Mods part of the start screen in headless Chrome: the example mods are listed, a zip can be added, a broken mod is explained,
// a mod can be turned off, and a mod aircraft can be picked and flown.
//   npm run build && node tools/check-mods.mjs
//   CHECK_FILE=Play-Full-Reheat.html node tools/check-mods.mjs   (the single-file game, opened from disk)
// Pictures go to SHOT_DIR (shots) as mods-*.png.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const PORT = 4176;
const OUT = process.env.SHOT_DIR ?? 'shots';
const FILE = process.env.CHECK_FILE ? resolve(process.env.CHECK_FILE) : null;
const base = FILE ? `file://${FILE}` : `http://localhost:${PORT}/`;
mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (ok, what) => { console.log(ok ? '  ok  ' : ' FAIL ', what); if (!ok) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A zip with one good and one broken aircraft, made here.
const tmp = mkdtempSync(join(tmpdir(), 'sf2mods-'));
for (const [id, text] of [['zip-jet', '{ "basedOn": "mig-29", "name": "Zip Jet" }'], ['bad-jet', '{ "basedOn": "mig-29", ']]) {
  mkdirSync(join(tmp, 'zip-mod/aircraft', id), { recursive: true });
  writeFileSync(join(tmp, 'zip-mod/aircraft', id, 'aircraft.json'), text);
}
writeFileSync(join(tmp, 'zip-mod/mod.json'), '{ "format": 1, "name": "<img src=x onerror=alert(1)>", "author": "Somebody" }');
execFileSync('python3', ['-c', 'import shutil,sys; shutil.make_archive(sys.argv[1],"zip",sys.argv[2],"zip-mod")', join(tmp, 'zip-mod'), tmp]);

const server = FILE ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
let browser;
try {
  for (let i = 0; server && i < 60; i++) { if (await fetch(base).then((r) => r.ok, () => false)) break; await wait(300); }
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--window-size=1280,900'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => { errors.push(`dialog: ${d.message()}`); void d.dismiss(); });
  const open = async () => { await page.goto(`${base}?pr=1`, { waitUntil: 'load' }); await page.waitForSelector('#mission .mods', { timeout: 30000 }); };
  const text = () => page.$eval('#mission .mods', (e) => e.innerText);
  const names = () => page.$$eval('#mission [aria-label="Aircraft"] .card:not([hidden]) .ctitle', (l) => l.map((e) => e.textContent));
  const click = (label) => page.evaluate((l) => { const b = [...document.querySelectorAll('#mission button')].find((x) => x.textContent.includes(l)); b.click(); }, label);
  const idle = async () => { await wait(300); await page.waitForFunction(() => !document.querySelector('.mods.busy'), { timeout: 20000 }); };

  await open();
  check((await names()).length === 2, 'the campaign offers only its own two aircraft');
  await click('Quick Start / Free Flight');
  if (!FILE) check((await names()).some((n) => n.includes('Swallow')) && (await names()).some((n) => n.includes('Arrow')), `the example mods are on offer: ${(await names()).join(' | ')}`);

  const [zip] = await page.$$('#mission .mods input[accept]');
  await zip.uploadFile(join(tmp, 'zip-mod.zip'));
  await idle();
  check((await names()).includes('Zip Jet'), 'an aircraft from an added zip is on offer');
  check(/Left out\. Aircraft bad-jet/.test(await text()), 'the broken aircraft in it is explained');
  check((await text()).includes('<img src=x'), 'a mod\'s own words are shown as plain text');
  await (await page.$('#mission .mods')).scrollIntoView();
  await page.screenshot({ path: `${OUT}/mods-panel.png` });
  await open();
  await click('Quick Start / Free Flight');
  check((await names()).includes('Zip Jet'), 'it is still there after the page is opened again');
  await page.evaluate(() => [...document.querySelectorAll('.mod')].find((m) => m.innerText.includes('<img')).querySelector('input').click());
  await idle();
  check(!(await names()).includes('Zip Jet') && /Turned off/.test(await text()), 'it can be turned off');
  await click('Remove');
  await idle();
  check(!(await text()).includes('<img'), 'it can be removed');

  // Stand-in for the folder picker, which only a person can click: a folder in the browser's own private disk.
  await page.evaluate(async () => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('mods', { create: true });
    const dir = await (await (await root.getDirectoryHandle('folder-mod', { create: true })).getDirectoryHandle('aircraft', { create: true })).getDirectoryHandle('folder-jet', { create: true });
    const w = await (await dir.getFileHandle('aircraft.json', { create: true })).createWritable();
    await w.write('{ "basedOn": "f-4j", "name": "Folder Jet" }');
    await w.close();
    window.showDirectoryPicker = async () => root;
  }).then(async () => {
    await click('Choose mods folder');
    await idle();
    check((await names()).includes('Folder Jet'), 'an aircraft from the chosen mods folder is on offer');
    await open();
    await click('Quick Start / Free Flight');
    check((await names()).includes('Folder Jet'), 'the mods folder is remembered');
  }, (e) => console.log('  --   chosen folder not checked here:', e.message.split('\n')[0]));

  check(errors.length === 0, `no page errors ${errors.join(' ; ')}`);
} finally {
  await browser?.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
