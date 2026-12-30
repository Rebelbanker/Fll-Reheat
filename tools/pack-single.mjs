// Makes ONE self-contained web page you can open by double-clicking, with no server and no internet:
//   npm run play        (= build, then this script)  ->  Play-Full-Reheat.html
// The game code, the small built-in Keflavik terrain and the 3D aircraft are packed inside the file (about 13 MB).
// The whole-Iceland scenery is NOT inside it: it is the `world` folder that must sit next to Play-Full-Reheat.html. Its files are
// small .js files that call __sf2w(...), which a browser will load from disk by double-click (fetch() of local data files is blocked).
// If the folder is missing, the game falls back to the built-in Keflavik terrain.
// Browsers will not run the normal build from a double-click, because it loads its files from a web address.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = process.env.PLAY_OUT ?? 'Play-Full-Reheat.html';
const assets = readdirSync('dist/assets');
const jsName = assets.find((f) => f.endsWith('.js'));
if (!jsName) throw new Error('No built game found. Run `npm run build` first.');

let js = readFileSync(`dist/assets/${jsName}`, 'utf8');
for (const name of assets.filter((f) => /\.(f32|bin|glb|jpg|jpeg|png|webp)$/.test(f))) {
  const mime = /\.png$/i.test(name) ? 'image/png'
    : /\.webp$/i.test(name) ? 'image/webp'
    : /\.jpe?g$/i.test(name) ? 'image/jpeg'
    : 'application/octet-stream';
  const dataUrl = `data:${mime};base64,${readFileSync(`dist/assets/${name}`).toString('base64')}`;
  const ref = `new URL("${name}",import.meta.url).href`;
  const altRef = `"./assets/${name}"`;
  if (js.includes(ref)) js = js.split(ref).join(JSON.stringify(dataUrl));
  else if (js.includes(altRef)) js = js.split(altRef).join(JSON.stringify(dataUrl));
  else throw new Error(`Could not find the reference to ${name} in the game code.`);
}
// An inline script must not contain a closing script tag.
js = js.split('</script').join('<\\/script');

let html = readFileSync('dist/index.html', 'utf8');
const tag = /<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/;
if (!tag.test(html)) throw new Error('Could not find the script tag in dist/index.html.');
html = html.replace(tag, () => `<script type="module">\n${js}\n</script>`);
writeFileSync(OUT, html);
console.log(`wrote ${OUT} (${(html.length / 1048576).toFixed(1)} MB)`);
