// Makes a copy of dist/ in ./preview that hosts with a short list of allowed file types can serve:
// the terrain tile (.f32) and the 3D aircraft (.glb) become base64 .json files, and the bundle is pointed at them.
//   npm run build && node tools/pack-preview.mjs [folder with a small cut of the world]
// The whole-Iceland world is too big for a preview link (64 MiB per publish, 20 MiB per file). Make a cut around Keflavik with
// `python3 tools/world/make_subset.py world world-preview` and pass that folder: it is copied to preview/world. Without it the
// preview falls back to the small built-in terrain.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

rmSync('preview', { recursive: true, force: true });
cpSync('dist', 'preview', { recursive: true });
if (process.argv[2]) {
  cpSync(process.argv[2], 'preview/world', { recursive: true });
  console.log(`copied the world cut ${process.argv[2]} -> preview/world`);
}
for (const name of readdirSync('preview/assets')) {
  if (!/\.(f32|bin|glb)$/.test(name)) continue;
  const json = name.replace(/\.(f32|bin|glb)$/, '.json');
  writeFileSync(`preview/assets/${json}`, JSON.stringify({ base64: readFileSync(`preview/assets/${name}`).toString('base64') }));
  rmSync(`preview/assets/${name}`);
  for (const js of readdirSync('preview/assets').filter((f) => f.endsWith('.js'))) {
    const p = `preview/assets/${js}`;
    writeFileSync(p, readFileSync(p, 'utf8').split(name).join(json));
  }
  console.log(`packed ${name} -> ${json}`);
}
