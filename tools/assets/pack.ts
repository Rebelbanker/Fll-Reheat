// Build C1: turns each downloaded material in the register into the game's two KTX2 layer files and the manifest.
//   world/mat/<layer>_a.ktx2   sRGB: RGB albedo, A height
//   world/mat/<layer>_b.ktx2   linear: RG normal X,Y (OpenGL style), B roughness, A ambient occlusion
//   world/mat/<layer>_a.js, <layer>_b.js   the same two images as raw RGBA, zlib, as __sf2w(...) .js files: what the game loads
//                              (Build C3; the KTX2 transcoder cannot run when the game is opened from disk)
//   world/mat/materials.json and materials.js   layer order for the texture arrays (read by the terrain material from Build C3)
//   npx tsx tools/assets/pack.ts [--size=1024] [--etc1s] [--no-ktx2] [id ...]
// Encoding is Basis Universal UASTC with Zstandard supercompression and mipmaps (--etc1s: much smaller, lower quality).
// Originals stay in assets/src/ (not shipped); world/ is the optional data folder that sits beside the game.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { encodeToKTX2 } from 'ktx2-encoder';
import { findMaps, manifestFor, mapPatterns, packMaterial, validateRegister, type MapKind, type Register, type RgbaImage } from './lib';

const args = process.argv.slice(2);
const sizeArg = args.find((a) => a.startsWith('--size='));
const size = sizeArg ? Number(sizeArg.slice(7)) : 1024;
const etc1s = args.includes('--etc1s');
const ktx2 = !args.includes('--no-ktx2');
const only = args.filter((a) => !a.startsWith('--'));
if (!Number.isInteger(Math.log2(size))) throw new Error('--size must be a power of two');

const reg = JSON.parse(readFileSync('tools/assets/register.json', 'utf8')) as Register;
const errs = validateRegister(reg);
if (errs.length) throw new Error(`The register has problems:\n- ${errs.join('\n- ')}`);

const readPng = (path: string): RgbaImage => {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length) };
};
const encode = (img: RgbaImage, srgb: boolean, normal: boolean) => encodeToKTX2(new Uint8Array(0), {
  isUASTC: !etc1s,
  needSupercompression: !etc1s,
  generateMipmap: true,
  isSetKTX2SRGBTransferFunc: srgb,
  isPerceptual: srgb,
  isNormalMap: normal && etc1s,
  qualityLevel: 192,
  imageDecoder: async () => img,
});

/** The world/ file wrapper (see src/world/blobs.ts): the key is the file name without .js. */
const jsBlob = (file: string, bytes: Uint8Array) => `__sf2w("${file.replace(/\.js$/, '')}","${Buffer.from(bytes).toString('base64')}");\n`;

const outDir = join('world', 'mat');
mkdirSync(outDir, { recursive: true });
const manifest = manifestFor(reg, size);
for (const l of manifest.layers) {
  if (only.length && !only.includes(l.id)) continue;
  const a = reg.assets.find((x) => x.id === l.id)!;
  const dir = join('assets', 'src', a.id);
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : files.push(join(d, e.name)); };
  walk(dir);
  const found = findMaps(files, mapPatterns(a));
  if (!found.color) throw new Error(`${a.id}: no colour map found in ${dir} (looked for *${mapPatterns(a).color}). Run fetch.ts first.`);
  const maps: Partial<Record<MapKind, RgbaImage>> = {};
  for (const [k, f] of Object.entries(found) as [MapKind, string][]) maps[k] = readPng(f);
  const missing = (['normal', 'roughness', 'ao', 'height'] as const).filter((k) => !maps[k]);
  const packed = packMaterial(maps, size, a.normalConvention ?? 'gl');
  writeFileSync(join(outDir, l.aJs), jsBlob(l.aJs, deflateSync(packed.a.data, { level: 9 })));
  writeFileSync(join(outDir, l.bJs), jsBlob(l.bJs, deflateSync(packed.b.data, { level: 9 })));
  if (ktx2) {
    writeFileSync(join(outDir, l.a), await encode(packed.a, true, false));
    writeFileSync(join(outDir, l.b), await encode(packed.b, false, true));
  }
  console.log(`${l.layer}: ${a.id} packed at ${size}${missing.length ? ` (no ${missing.join(', ')} map: defaults used)` : ''}`);
}
writeFileSync(join(outDir, 'materials.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(outDir, 'materials.js'), jsBlob('materials.js', new TextEncoder().encode(JSON.stringify(manifest))));
console.log(`${manifest.layers.length} layer(s) in ${join(outDir, 'materials.json')}`);
