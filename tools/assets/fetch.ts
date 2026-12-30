// Build C1: downloads the outside textures and models listed in tools/assets/register.json into assets/src/<id>/,
// checks (or, with --record, records) each file's SHA-256, unpacks zip files, and saves SOURCE.txt and LICENSE.txt
// beside them. Refuses anything whose licence is not allowed (see lib.ts).
//   npx tsx tools/assets/fetch.ts            fetch every asset that is not removed and not yet downloaded
//   npx tsx tools/assets/fetch.ts <id> ...   only these
//   npx tsx tools/assets/fetch.ts --record   also write new checksums and status "downloaded" into the register
//   npx tsx tools/assets/fetch.ts --check    only check the register, download nothing
// Run it on a computer with internet access (Alex's Mac); assets/src/ is not in git, the register is.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { licenceText, sourceText, validateRegister, type Register } from './lib';

const REGISTER = 'tools/assets/register.json';
const args = process.argv.slice(2);
const record = args.includes('--record');
const checkOnly = args.includes('--check');
const only = args.filter((a) => !a.startsWith('--'));

const reg = JSON.parse(readFileSync(REGISTER, 'utf8')) as Register;
const errs = validateRegister(reg);
if (errs.length) {
  console.error(`The register has problems:\n- ${errs.join('\n- ')}`);
  process.exit(1);
}
console.log(`Register OK: ${reg.assets.length} asset(s).`);
if (checkOnly) process.exit(0);

const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const unzip = (file: string, dir: string) => {
  try {
    execFileSync('unzip', ['-o', '-q', file, '-d', dir], { stdio: 'inherit' });
  } catch {
    execFileSync('tar', ['-xf', file, '-C', dir], { stdio: 'inherit' }); // bsdtar on macOS and Windows reads zip too
  }
};

let changed = false;
let failed = 0;
for (const a of reg.assets) {
  if (a.status === 'removed' || a.origin === 'generated' || !a.download) continue;
  if (only.length && !only.includes(a.id)) continue;
  const dir = join('assets', 'src', a.id);
  const target = join(dir, a.download.file);
  mkdirSync(dir, { recursive: true });
  let buf: Buffer;
  if (existsSync(target) && a.sha256?.[a.download.file]) {
    buf = readFileSync(target);
  } else {
    console.log(`Downloading ${a.id}: ${a.download.url}`);
    const res = await fetch(a.download.url, { headers: { 'user-agent': 'full-reheat-asset-fetch' } });
    if (!res.ok) {
      console.error(`  failed: HTTP ${res.status}`);
      failed++;
      continue;
    }
    buf = Buffer.from(await res.arrayBuffer());
    writeFileSync(target, buf);
  }
  const hash = sha256(buf);
  const want = a.sha256?.[a.download.file];
  if (want && want !== hash) {
    console.error(`  ${a.id}: checksum differs from the register (${hash} vs ${want}). The file on the site changed; look at it and the licence again before using it.`);
    failed++;
    continue;
  }
  if (!want) {
    if (!record) {
      console.error(`  ${a.id}: no checksum in the register yet. Run again with --record after checking the licence on ${a.page}.`);
      failed++;
      continue;
    }
    a.sha256 = { ...(a.sha256 ?? {}), [a.download.file]: hash };
    a.downloaded = new Date().toISOString().slice(0, 10);
    if (a.status === 'candidate') a.status = 'downloaded';
    changed = true;
  }
  if (a.download.unzip) unzip(target, dir);
  writeFileSync(join(dir, 'SOURCE.txt'), sourceText(a, a.downloaded ?? new Date().toISOString().slice(0, 10)));
  writeFileSync(join(dir, 'LICENSE.txt'), licenceText(a));
  console.log(`  ${a.id}: OK (${(buf.length / 1048576).toFixed(1)} MB, ${readdirSync(dir).length} files)`);
}
if (changed) {
  writeFileSync(REGISTER, JSON.stringify(reg, null, 2) + '\n');
  console.log('Register updated with new checksums. Next: npx tsx tools/assets/pack.ts, then npx tsx tools/assets/attribution.ts');
}
process.exit(failed ? 1 : 0);
