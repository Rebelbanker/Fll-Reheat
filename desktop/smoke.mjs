// Installs the finished app the way a player would and checks that it opens and the game starts. Used by .github/workflows/desktop.yml:
//   node desktop/smoke.mjs mac|win
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const kind = process.argv[2];
const release = join(import.meta.dirname, 'release');
const PORT = 9333;
let exe;
if (kind === 'mac') {
  const at = join(tmpdir(), 'full-reheat-dmg');
  execFileSync('hdiutil', ['attach', '-nobrowse', '-mountpoint', at, join(release, 'Full-Reheat-Mac.dmg')], { stdio: 'inherit' });
  const app = '/Applications/Full Reheat.app';
  execFileSync('cp', ['-R', join(at, 'Full Reheat.app'), app]);
  execFileSync('hdiutil', ['detach', at]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(execFileSync('lipo', ['-archs', join(app, 'Contents/MacOS/Full Reheat')], { encoding: 'utf8' }).trim());
  exe = join(app, 'Contents/MacOS/Full Reheat');
} else {
  execFileSync(join(release, 'Full-Reheat-Windows-Setup.exe'), ['/S'], { stdio: 'inherit' });
  exe = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local'), 'Programs/Full Reheat/Full Reheat.exe');
  if (!existsSync(exe)) exe = join(process.env.LOCALAPPDATA, 'Programs/full-reheat-desktop/Full Reheat.exe');
}
if (!existsSync(exe)) throw new Error(`Not installed where expected: ${exe}`);
console.log(`Installed: ${exe}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A picture of the whole screen, as the player would see it. Only for people to look at: a machine that will not give one does not fail the check. */
function picture(name) {
  const file = join(release, `smoke-${kind}-${name}.png`);
  try {
    if (kind === 'mac') execFileSync('screencapture', ['-x', file], { timeout: 20_000 });
    else {
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`], { timeout: 30_000 });
    }
  } catch (e) { console.log(`(no picture of ${name}: ${e.message})`); }
}

// Until the scenery release is public the download cannot be checked, and the log says so.
const { base, parts } = JSON.parse(readFileSync(join(import.meta.dirname, 'scenery.json'), 'utf8'));
const published = (await fetch(base + parts[0].file, { method: 'HEAD' })).ok;
if (!published) console.log('NOT CHECKED: the scenery download, because its release is not public yet.');

async function session(name, env, match, look, flags = []) {
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`, ...flags], { env: { ...process.env, ...env }, stdio: 'inherit' });
  try {
    let browser;
    for (let i = 0; !browser; i++) {
      await sleep(1000);
      browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null, protocolTimeout: 300_000 }).catch((e) => { if (i > 60) throw e; });
    }
    let page;
    for (let i = 0; !page; i++) {
      page = (await browser.pages()).find((p) => p.url().includes(match));
      if (!page && i > 30) throw new Error(`No ${match} window`);
      await sleep(500);
    }
    await look(page);
    picture(name);
    await browser.disconnect();
  } finally {
    child.kill();
    await sleep(3000);
  }
}

await session('start', {}, 'start.html', async (page) => {
  await page.waitForFunction(() => document.getElementById('version').textContent !== '', { timeout: 30_000 });
  console.log('Start window:', await page.$eval('#fly', (b) => b.textContent), '|', await page.$eval('#text', (b) => b.textContent));
  if (!published) return;
  await page.click('#get'); // the real download, from the real address
  await page.waitForFunction(() => document.getElementById('get').hidden, { timeout: 15 * 60_000, polling: 2000 });
  console.log('Scenery:', await page.$eval('#text', (b) => b.textContent));
});

// GitHub's machines have no graphics card, and drawing WebGPU on the processor takes minutes a frame. So the game is drawn here with the
// software WebGL that the project's other picture checks use. It shows that the installed game loads, flies and draws, not how it looks or
// how fast it runs on a real card: try that on a real computer before a release.
const SOFTWARE = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=WebGPU'];
await session('game', { FULL_REHEAT_TEST: '?menu=0&gfx=low&demo=takeoff' }, 'fullreheat://game/', async (page) => {
  await page.evaluate(() => { window.smokeErrors = []; window.addEventListener('error', (e) => window.smokeErrors.push(e.message)); });
  await page.waitForFunction(() => window.__sf2?.ready, { timeout: 240_000, polling: 1000 });
  const first = await page.evaluate(() => ({ frames: window.__sf2.frames, t: window.__sf2.state().time }));
  await page.waitForFunction((f) => window.__sf2.frames > f.frames + 5 && window.__sf2.state().time > f.t, { timeout: 200_000, polling: 1000 }, first);
  console.log('The game runs:', await page.evaluate(() => JSON.stringify({ frames: window.__sf2.frames, seconds: window.__sf2.state().time, errors: window.smokeErrors })));
  if (published) for (const f of ['world/index.js', 'world/mat/snow-v2_a7.js', 'packs/oslo-1986/world/index.js']) {
    const status = await page.evaluate((u) => fetch(u).then((r) => r.status), f);
    if (status !== 200) throw new Error(`${f} is not in the scenery (${status})`);
  }
}, SOFTWARE);
process.exit(0);
