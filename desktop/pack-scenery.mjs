// Packs the scenery into the parts the app downloads, and writes scenery.json to match:
//   node desktop/pack-scenery.mjs <game folder holding world/ and packs/> <output folder> [release name]
// Then put every .tgz on the GitHub release of that name. Never change the files of a release that is already public: use a new name.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as tar from 'tar';

const [root, out, release = 'scenery-1'] = process.argv.slice(2);
if (!root || !out) throw new Error('Usage: node desktop/pack-scenery.mjs <game folder> <output folder> [release name]');
const PART = 200e6; // bytes before packing; the files shrink by about a quarter

const list = (dir) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile() && d.name !== '.DS_Store')
  .map((d) => join(d.parentPath, d.name).slice(resolve(root).length + 1).replaceAll('\\', '/'))
  .sort();

// The plain ground pictures are only for chips that cannot read the packed ones (_a7, _b7), and no Mac or PC needs that.
const plain = (f) => /^world\/mat\/.+_[ab]\.js$/.test(f);
const missing = list('world').filter(plain).map((f) => f.replace(/\.js$/, '7.js')).filter((f) => !existsSync(join(root, f)));
if (missing.length) throw new Error(`Run tools/assets/pack_bc7.py first. Missing: ${missing.join(', ')}`);
if (!existsSync(join(root, 'world/index.js'))) throw new Error('world/index.js is missing.');

mkdirSync(out, { recursive: true });
const parts = [];
for (const [name, files] of [['iceland', list('world').filter((f) => !plain(f))], ['oslo', list('packs/oslo-1986/world')]]) {
  let batch = [];
  let size = 0;
  let n = 0;
  const flush = async () => {
    const file = `${name}-${String(++n).padStart(2, '0')}.tgz`;
    await tar.c({ cwd: root, file: join(out, file), gzip: { level: 5 }, portable: true }, batch);
    const hash = createHash('sha256');
    for await (const c of createReadStream(join(out, file))) hash.update(c);
    parts.push({ file, size: statSync(join(out, file)).size, sha256: hash.digest('hex') });
    console.log(`${file}: ${batch.length} files, ${(parts.at(-1).size / 1e6).toFixed(0)} MB`);
    batch = [];
    size = 0;
  };
  for (const f of files) {
    batch.push(f);
    size += statSync(join(root, f)).size;
    if (size >= PART) await flush();
  }
  if (batch.length) await flush();
}
writeFileSync(join(import.meta.dirname, 'scenery.json'), `${JSON.stringify({
  version: release, base: `https://github.com/Rebelbanker/Full-Reheat/releases/download/${release}/`, parts,
}, null, 2)}\n`);
console.log(`${parts.length} parts, ${(parts.reduce((s, p) => s + p.size, 0) / 1e9).toFixed(2)} GB. Wrote desktop/scenery.json.`);
