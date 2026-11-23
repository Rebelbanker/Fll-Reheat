// W0: line of sight over the real Iceland heights (claude/WEAPONS-PLAN.md section 3). Needs a world folder with index.js, coarse.js,
// coarsemax.js and the fine height tiles around Keflavik; skipped otherwise. SF2_LOS_WORLD points at another folder (the workspace keeps a
// small cut of the real data there).
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { K_RADAR, Rng, lineOfSight, type LosTerrain } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { TiledHeights, decodeHeights } from '../src/world/heights';
import { WorldLosTerrain } from '../src/world/losTerrain';

const DIR = process.env.SF2_LOS_WORLD ?? fileURLToPath(new URL('../world', import.meta.url));
const have = existsSync(`${DIR}/index.js`) && existsSync(`${DIR}/coarse.js`) && existsSync(`${DIR}/coarsemax.js`) && existsSync(`${DIR}/h`);

async function load() {
  const src = new FileBlobSource(DIR);
  const index = JSON.parse(new TextDecoder().decode((await src.fetchBlob('index.js'))!)) as WorldIndex;
  const grid = new WorldGrid(index);
  const rows = grid.ny * index.coarseCells + 1;
  const cols = grid.nx * index.coarseCells + 1;
  const coarse = await decodeHeights((await src.fetchBlob('coarse.js'))!, rows, cols, index);
  const coarseMax = await decodeHeights((await src.fetchBlob('coarsemax.js'))!, rows, cols, index);
  const heights = new TiledHeights(grid, coarse);
  const tiles: Array<[number, number, Float32Array]> = [];
  for (const f of readdirSync(`${DIR}/h`)) {
    const m = /^h_(\d+)_(\d+)\.js$/.exec(f);
    if (!m) continue;
    const tx = Number(m[1]);
    const ty = Number(m[2]);
    const data = await decodeHeights((await src.fetchBlob(`h/${f}`))!, grid.posts, grid.posts, index);
    tiles.push([tx, ty, data]);
  }
  return { grid, index, coarse, coarseMax, heights, tiles };
}

describe.skipIf(!have)('line of sight over real Iceland', () => {
  it('coarsemax keeps the highest fine ground within 128 m of every post (never lower than the fine tiles)', async () => {
    const w = await load();
    const cols = w.grid.nx * w.index.coarseCells + 1;
    let checked = 0;
    for (const [tx, ty, data] of w.tiles.slice(0, 6)) {
      for (let r = 0; r < w.grid.posts; r += 3) {
        for (let c = 0; c < w.grid.posts; c += 3) {
          // Nearest coarse post to this fine post: within 128 m in both directions, so its value must be at least this height.
          const R = ty * w.index.coarseCells + Math.round(r / 4);
          const C = tx * w.index.coarseCells + Math.round(c / 4);
          expect(w.coarseMax[R * cols + C]!).toBeGreaterThanOrEqual(data[r * w.grid.posts + c]! - 0.06);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(20000);
    for (let i = 0; i < w.coarse.length; i++) if (w.coarseMax[i]! < Math.max(w.coarse[i]!, 0) - 0.06) throw new Error(`post ${i} is below the coarse grid`);
  });

  it('with the fine tiles loaded, the speed-up gives the same answers as the slow walk; far away the max grid blocks at least as often as the averaged one', async () => {
    const w = await load();
    for (const [tx, ty, data] of w.tiles) w.heights.set(tx, ty, data);
    const fast = new WorldLosTerrain(w.heights, w.coarseMax);
    expect(fast.hasMaxGrid).toBe(true);
    const slow: LosTerrain = { heightAt: (x, y) => fast.heightAt(x, y), postM: 64 };
    const rng = new Rng(5);
    let blocked = 0;
    for (let i = 0; i < 1500; i++) {
      const a = { x: (rng.next() - 0.5) * 50000, y: (rng.next() - 0.6) * 50000, z: rng.next() * 500 };
      const b = { x: (rng.next() - 0.5) * 50000, y: (rng.next() - 0.6) * 50000, z: rng.next() * 500 };
      const f = lineOfSight(fast, a, b, { k: K_RADAR });
      expect(f.clear).toBe(lineOfSight(slow, a, b, { k: K_RADAR }).clear);
      if (!f.clear) blocked++;
    }
    expect(blocked).toBeGreaterThan(100);
    // No fine tiles: the max grid against the plain averaged grid, far from the player.
    const none = await load();
    const withMax = new WorldLosTerrain(none.heights, none.coarseMax);
    const averaged = new WorldLosTerrain(none.heights, null);
    let maxBlocks = 0;
    let avgBlocks = 0;
    const rng2 = new Rng(9);
    for (let i = 0; i < 1500; i++) {
      const a = { x: (rng2.next() - 0.5) * 60000, y: (rng2.next() - 0.6) * 60000, z: 20 + rng2.next() * 300 };
      const b = { x: (rng2.next() - 0.5) * 60000, y: (rng2.next() - 0.6) * 60000, z: 20 + rng2.next() * 300 };
      const m = !lineOfSight(withMax, a, b).clear;
      const v = !lineOfSight(averaged, a, b).clear;
      if (m) maxBlocks++;
      if (v) avgBlocks++;
      if (v) expect(m).toBe(true);
    }
    expect(maxBlocks).toBeGreaterThanOrEqual(avgBlocks);
  });

  it('a radar at Keflavik loses a jet that drops behind the Reykjanes hills, and sees it again when it climbs', async () => {
    const w = await load();
    for (const [tx, ty, data] of w.tiles) w.heights.set(tx, ty, data);
    const terr = new WorldLosTerrain(w.heights, w.coarseMax);
    const radar = { x: 1500, y: 0, z: Math.max(terr.heightAt(1500, 0), 0) + 10 }; // a 10 m mast by the runway
    // Walk out to the east-south-east, past the hills about 17 km away (up to about 340 m high), and find a spot 150 m above the ground
    // the radar cannot see. (Exploring the data: on this bearing a jet at 150 m disappears from about 18.5 km.)
    let hidden: { x: number; y: number; z: number } | null = null;
    for (let d = 5000; d <= 25000 && !hidden; d += 250) {
      const x = radar.x + d * Math.sin((120 * Math.PI) / 180);
      const y = radar.y + d * Math.cos((120 * Math.PI) / 180);
      const p = { x, y, z: Math.max(terr.heightAt(x, y), 0) + 150 };
      const r = lineOfSight(terr, radar, p, { k: K_RADAR });
      if (!r.clear && r.blockedBy === 'terrain') hidden = p;
    }
    expect(hidden).not.toBeNull();
    expect(lineOfSight(terr, radar, { ...hidden!, z: 1500 }, { k: K_RADAR }).clear).toBe(true);
  });
});
