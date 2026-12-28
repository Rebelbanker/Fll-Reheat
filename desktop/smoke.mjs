// Installs the finished app the way a player would and checks that it opens and the game starts. Used by .github/workflows/desktop.yml:
//   node desktop/smoke.mjs mac|win
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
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

async function session(name, env, match, look) {
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`], { env: { ...process.env, ...env }, stdio: 'inherit' });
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
    const shot = page.screenshot({ path: join(release, `smoke-${kind}-${name}.png`) });
    await Promise.race([shot, sleep(60_000).then(() => console.log(`(no picture of ${name})`))]).catch((e) => console.log(`(no picture of ${name}: ${e.message})`));
    await browser.disconnect();
  } finally {
    child.kill();
    await sleep(3000);
  }
}

await session('start', {}, 'start.html', async (page) => {
  await page.waitForFunction(() => document.getElementById('version').textContent !== '', { timeout: 30_000 });
  console.log('Start window:', await page.$eval('#fly', (b) => b.textContent), '|', await page.$eval('#text', (b) => b.textContent));
});

// Low graphics: these machines have no real graphics card, so this checks that the game loads and flies, not how fast or how pretty.
await session('game', { FULL_REHEAT_TEST: '?menu=0&gfx=low' }, 'fullreheat://game/', async (page) => {
  console.log('WebGPU offered:', await page.evaluate(() => Boolean(navigator.gpu)));
  await page.waitForFunction(() => Boolean(window.__sf2), { timeout: 280_000 });
  console.log('The game started.');
});
process.exit(0);
