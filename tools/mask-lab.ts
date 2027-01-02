// Compares what each radar in the campaign can see with the game's height data (fine tiles only near the player) and with the full fine map.
// WORLD=<world folder> npx vite-node tools/mask-lab.ts
import '../src/data/aircraft'; // the weapons, guns and missiles too
import { readFileSync, readdirSync } from 'node:fs';
import { groundContent } from '../src/data/ground';
import { createCampaignAtStage, spawnCampaignWorldTargets } from '../src/campaign/engine';
import { ICELAND_GCI_SITES, K_RADAR, NATO_RADAR_SPECS, NATO_SAM_CATALOG, NAVAL_RADAR_SPECS, SAM_CATALOG, lineOfSight } from '../src/sim';
import { WorldGrid } from '../src/world/grid';
import { TiledHeights, decodeHeights } from '../src/world/heights';
import { WorldLosTerrain } from '../src/world/losTerrain';
const W = process.env.WORLD!, N = Number(process.env.N ?? 300);
const blob = (f: string) => { const s = readFileSync(`${W}/${f}`, 'utf8'); return new Uint8Array(Buffer.from(s.slice(s.indexOf(',"') + 2, s.lastIndexOf('"')), 'base64')); };
const index = JSON.parse(new TextDecoder().decode(blob('index.js')));
const grid = new WorldGrid(index), rows = grid.ny * index.coarseCells + 1, cols = grid.nx * index.coarseCells + 1;
const coarse = await decodeHeights(blob('coarse.js'), rows, cols, index), cmax = await decodeHeights(blob('coarsemax.js'), rows, cols, index);
const tiles: Array<[number, number, Float32Array]> = [];
for (const f of readdirSync(`${W}/h`)) { const m = /h_(\d+)_(\d+)\.js/.exec(f); if (m) tiles.push([+m[1]!, +m[2]!, await decodeHeights(blob(`h/${f}`), index.posts, index.posts, index)]); }
const full = new TiledHeights(grid, coarse), game = new TiledHeights(grid, coarse);
for (const t of tiles) full.set(...t);
// KEEP: fine tiles stay loaded within this many metres of every radar and missile site on land (the game: SITE_HEIGHTS_M in world/streamer.ts).
const KEEP = Number(process.env.KEEP ?? 10_000), kept = new Set<string>();
const near = (x: number, y: number) => { for (const [tx, ty, d] of tiles) if (kept.has(`${tx},${ty}`) || grid.distanceToTile(tx, ty, x, y) < 28_000) game.set(tx, ty, d); else game.drop(tx, ty); };
const T = new WorldLosTerrain(full, cmax), G = new WorldLosTerrain(game, cmax);
const gz = (h: TiledHeights, x: number, y: number) => Math.max(0, h.heightAt(x, y));
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const camp: any = createCampaignAtStage((process.env.STAGE ?? 'stage-3-beachhead') as any, 'normal', 1986);
const list = spawnCampaignWorldTargets(camp, (x, y) => gz(game, x, y), groundContent().types);
const seen = new Set<string>(), sites: Array<{ n: string; x: number; y: number; m: number; r: number }> = [];
for (const g of list) {
  const nato = g.type.faction === 'nato', sp = (nato ? NATO_RADAR_SPECS : NAVAL_RADAR_SPECS)[g.type.id], sam = (nato ? NATO_SAM_CATALOG : SAM_CATALOG)[g.type.id];
  if (!sp && !sam) continue;
  const key = `${g.type.id}:${Math.round(g.pos.x / 3000)}:${Math.round(g.pos.y / 3000)}`; if (seen.has(key)) continue; seen.add(key);
  sites.push({ n: `${nato ? 'NATO' : 'SOV '} ${g.type.id}`, x: g.pos.x, y: g.pos.y, m: sp?.mastHeightM ?? Math.max(4, g.type.sizeM[2]), r: Math.min(sp?.maxRangeM ?? sam!.maxRangeM, 150_000) });
}
for (const s of sites) if (!s.n.includes('ship')) for (const [tx, ty] of tiles) if (KEEP > 0 && grid.distanceToTile(tx, ty, s.x, s.y) < KEEP) kept.add(`${tx},${ty}`);
console.log(`${kept.size} tiles kept for ${sites.filter((s) => !s.n.includes('ship')).length} land sites, ${(kept.size * index.posts ** 2 * 4 / 1e6).toFixed(1)} MB, tile ${index.tileM} m`);
const tab = new Map<string, number[]>();
for (const s of sites) for (let k = 0; k < N; k++) {
  const a = rnd() * 2 * Math.PI, d = 3000 + rnd() * (s.r - 3000), agl = [60, 150, 600, 3000][k % 4]!, x = s.x + Math.sin(a) * d, y = s.y + Math.cos(a) * d;
  if (k % 20 < 4) near(x, y);
  const t = { x, y, z: gz(full, x, y) + agl };
  if (k % 20 >= 4) near(x, y);
  // the site stands on whatever ground was known when it was placed: the averaged coarse map
  const zc = Math.max(0, coarse.length ? full.coarseAt(s.x, s.y) : 0), zt = gz(full, s.x, s.y);
  const truth = lineOfSight(T, { x: s.x, y: s.y, z: zt + s.m }, t, { k: K_RADAR }).clear;
  const now = lineOfSight(G, { x: s.x, y: s.y, z: zc + s.m }, t, { k: K_RADAR });
  const key = `${s.n} | ${d < 28_000 ? 'near' : 'far '}`; let v = tab.get(key); if (!v) tab.set(key, (v = [0, 0, 0, 0, 0])); 
  v[0]!++; if (truth) v[1]!++; if (now.clear) v[2]!++; if (truth && !now.clear) { v[3]!++; } if (!truth && now.clear) v[4]!++;
}
console.log('type | jet near/far | looks, truly in view, in view in the game, wrongly hidden, wrongly seen');
for (const [k, v] of [...tab].sort()) console.log(k, v.join(' '));
console.log('\nsite: ground (full map) / ground (coarse) / highest-ground map at the site, mast');
for (const s of sites) { const zt = gz(full, s.x, s.y), zc = full.coarseAt(s.x, s.y); game.drop(grid.tileX(s.x), grid.tileY(s.y)); const zm = G.heightAt(s.x, s.y); console.log(s.n, (s.x / 1000).toFixed(0), (s.y / 1000).toFixed(0), zt.toFixed(0), zc.toFixed(0), zm.toFixed(0), s.m, zm > zc + s.m ? 'BURIED' : ''); }
for (const s of ICELAND_GCI_SITES) console.log(s.id, gz(full, s.pos.x, s.pos.y).toFixed(0), s.pos.z);
